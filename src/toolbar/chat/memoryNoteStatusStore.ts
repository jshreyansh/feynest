import { useCallback, useSyncExternalStore } from "react";
import type { MemoryNote } from "../../../shared/memory";

type NoteStatus = MemoryNote["status"] | null | undefined;
type MemoryApi = NonNullable<Window["feynest"]>["memory"];

/**
 * Shared subscription hub for memory note statuses shown on `MemoryToolCard`s.
 *
 * Keeps at most ONE `window.feynest.memory.onStoreChanged` IPC listener active
 * regardless of how many memory cards are mounted across all open chat threads,
 * and releases both the listener and cached statuses as soon as the last card
 * unmounts.
 */
const listenersByPath = new Map<string, Set<() => void>>();
const statusByPath = new Map<string, NoteStatus>();
const latestSeqByPath = new Map<string, number>();

let requestSeq = 0;
let subscribedApi: MemoryApi | null = null;
let storeChangedOff: (() => void) | null = null;

function memoryApi(): MemoryApi | undefined {
  return typeof window === "undefined" ? undefined : window.feynest?.memory;
}

function loadStatus(filePath: string): void {
  const api = memoryApi();
  if (!api?.noteStatus) return;
  const seq = ++requestSeq;
  latestSeqByPath.set(filePath, seq);
  void api
    .noteStatus(filePath)
    .then((status) => {
      if (!listenersByPath.has(filePath)) return;
      if (latestSeqByPath.get(filePath) !== seq) return;
      if (statusByPath.get(filePath) === status) return;
      statusByPath.set(filePath, status);
      for (const notify of listenersByPath.get(filePath)!) notify();
    })
    .catch((err: unknown) => console.error("[chat] note status", err));
}

function refreshAll(): void {
  for (const filePath of listenersByPath.keys()) loadStatus(filePath);
}

function ensureStoreSubscription(): void {
  const api = memoryApi();
  if (!api?.onStoreChanged) return;
  if (subscribedApi === api && storeChangedOff) return;
  storeChangedOff?.();
  storeChangedOff = api.onStoreChanged(refreshAll) ?? null;
  subscribedApi = api;
}

function releaseStoreSubscriptionIfIdle(): void {
  if (listenersByPath.size > 0) return;
  storeChangedOff?.();
  storeChangedOff = null;
  subscribedApi = null;
}

function subscribeNoteStatus(filePath: string, onChange: () => void): () => void {
  let set = listenersByPath.get(filePath);
  const firstForPath = !set;
  if (!set) {
    set = new Set();
    listenersByPath.set(filePath, set);
  }
  set.add(onChange);
  ensureStoreSubscription();
  if (firstForPath) loadStatus(filePath);

  return () => {
    const current = listenersByPath.get(filePath);
    if (!current) return;
    current.delete(onChange);
    if (current.size === 0) {
      listenersByPath.delete(filePath);
      statusByPath.delete(filePath);
      latestSeqByPath.delete(filePath);
      releaseStoreSubscriptionIfIdle();
    }
  };
}

function getNoteStatus(filePath: string): NoteStatus {
  return statusByPath.get(filePath);
}

export function useMemoryNoteStatus(filePath: string | null): NoteStatus {
  const subscribe = useCallback(
    (onChange: () => void) => (filePath ? subscribeNoteStatus(filePath, onChange) : () => {}),
    [filePath],
  );
  const getSnapshot = useCallback(
    () => (filePath ? getNoteStatus(filePath) : undefined),
    [filePath],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
