import { create } from "zustand";
import type { DelegationRecord } from "../../shared/delegation";

/**
 * The work handed out to agents, mirrored once from the main process's
 * delegation ledger for every chat on screen. The ledger owns the facts;
 * this keeps a copy, plus which cancels are under way and which failed.
 */

type DelegationsApi = Window["feynest"]["delegations"];

interface DelegationsState {
  /** Each chat's delegations, newest change first. */
  bySubscriber: Readonly<Record<string, readonly DelegationRecord[]>>;
  loadError: string | null;
  cancelling: Readonly<Record<string, true>>;
  /** Why a cancel failed, by delegation id. Empty when the main process gave no reason. */
  cancelErrors: Readonly<Record<string, string>>;
  /** Stops the worker and closes its delegation. True when it was still open. */
  cancel: (delegationId: string) => Promise<boolean>;
}

const NONE: readonly DelegationRecord[] = Object.freeze([]);

const api = (): DelegationsApi | undefined => (typeof window === "undefined" ? undefined : window.feynest?.delegations);

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function without<T>(record: Readonly<Record<string, T>>, id: string): Readonly<Record<string, T>> {
  if (!(id in record)) return record;
  const { [id]: _gone, ...rest } = record;
  return rest;
}

export const useDelegationsStore = create<DelegationsState>((set, get) => ({
  bySubscriber: {},
  loadError: null,
  cancelling: {},
  cancelErrors: {},
  cancel: async (delegationId) => {
    const from = api();
    if (!from || get().cancelling[delegationId]) return false;
    set((s) => ({ cancelling: { ...s.cancelling, [delegationId]: true }, cancelErrors: without(s.cancelErrors, delegationId) }));
    let ok = false;
    let error: string | null = null;
    try {
      ok = (await from.cancel(delegationId)).ok;
      if (!ok) error = "";
    } catch (e) {
      error = words(e);
    }
    set((s) => ({
      cancelling: without(s.cancelling, delegationId),
      cancelErrors: error === null ? s.cancelErrors : { ...s.cancelErrors, [delegationId]: error },
    }));
    await loadDelegations();
    return ok;
  },
}));

function ingest(records: readonly DelegationRecord[]): void {
  useDelegationsStore.setState((s) => {
    const next: Record<string, readonly DelegationRecord[]> = {};
    for (const r of records) next[r.subscriberId] = [...(next[r.subscriberId] ?? []), r];
    // A chat whose delegations didn't change keeps its list, so it doesn't draw again.
    for (const id of Object.keys(next)) {
      const before = s.bySubscriber[id];
      if (before && JSON.stringify(before) === JSON.stringify(next[id])) next[id] = before;
    }
    return { bySubscriber: next, loadError: null };
  });
}

let loading: Promise<void> | null = null;
let changedMeanwhile = false;

/** Reads the ledger. Changes that arrive during a read are read once more after it. */
export function loadDelegations(): Promise<void> {
  if (loading) {
    changedMeanwhile = true;
    return loading;
  }
  loading = (async () => {
    try {
      do {
        changedMeanwhile = false;
        const from = api();
        if (!from) return;
        ingest(await from.list());
      } while (changedMeanwhile);
    } catch (e) {
      useDelegationsStore.setState({ loadError: words(e) });
    } finally {
      loading = null;
    }
  })();
  return loading;
}

let subscribed = false;

/** Starts mirroring the ledger: once, however many chats ask. */
export function startDelegations(): void {
  const from = api();
  if (subscribed || !from) return;
  subscribed = true;
  from.onChanged(() => void loadDelegations());
  void loadDelegations();
}

export function selectDelegations(subscriberId: string): (s: Pick<DelegationsState, "bySubscriber">) => readonly DelegationRecord[] {
  return (s) => s.bySubscriber[subscriberId] ?? NONE;
}
