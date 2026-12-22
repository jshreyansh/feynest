import { useSyncExternalStore } from "react";
import { Settings } from "react-native";
import {
  openThread,
  parseInbox,
  reconcileInbox,
  settleThread,
  unsettleThread,
  type InboxThread,
  type ThreadInbox,
} from "./threadInboxModel";

/** Kept in the phone's own settings (NSUserDefaults), read synchronously so the list is right on its first frame. */
const KEY = "feynest.threadInbox.v1";

let inbox: ThreadInbox | null = null;
const listeners = new Set<() => void>();

function current(): ThreadInbox {
  if (!inbox) {
    const raw: unknown = Settings.get(KEY);
    inbox = parseInbox(raw, Date.now());
    // The first run's `since` has to outlive this launch.
    if (!raw) Settings.set({ [KEY]: JSON.stringify(inbox) });
  }
  return inbox;
}

function commit(next: ThreadInbox): void {
  if (next === current()) return;
  inbox = next;
  Settings.set({ [KEY]: JSON.stringify(next) });
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useThreadInbox = (): ThreadInbox => useSyncExternalStore(subscribe, current, current);

export const markThreadOpened = (thread: Pick<InboxThread, "terminalId" | "lastAt">) =>
  commit(openThread(current(), thread, Date.now()));
export const settle = (thread: InboxThread) => commit(settleThread(current(), thread, Date.now()));
export const unsettle = (thread: Pick<InboxThread, "terminalId">) => commit(unsettleThread(current(), thread, Date.now()));
export const reconcileThreads = (threads: readonly InboxThread[]) => commit(reconcileInbox(current(), threads));
