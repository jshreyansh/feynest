import { create } from "zustand";
import { applyActivityDelta, mirrorOfSnapshot, type ActivityDelta, type ActivityMirror, type PublishedActivity } from "../../shared/agent-activity";

/**
 * What every agent is doing, mirrored once from the main process for the whole
 * window. When a read fails the last copy stays, marked unconfirmed. A
 * terminal's screen output is never used in its place.
 */

type ActivityApi = Window["feynest"]["activity"];

interface AgentActivityState {
  /** Null until the first snapshot arrives. */
  mirror: ActivityMirror | null;
  /** The copy may be out of date: changes were missed and couldn't be read again yet. */
  unconfirmed: boolean;
}

const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];

export const useAgentActivityStore = create<AgentActivityState>(() => ({ mirror: null, unconfirmed: true }));

const api = (): ActivityApi | undefined => (typeof window === "undefined" ? undefined : window.feynest?.activity);

let stop: (() => void) | null = null;
let loading: Promise<void> | null = null;
/** Which read is the current one. */
let reading = 0;
/** Changes that arrived while a snapshot was being read. */
let held: ActivityDelta[] = [];
let retry: ReturnType<typeof setTimeout> | null = null;
let failures = 0;

function receive(delta: ActivityDelta): void {
  if (loading) {
    held.push(delta);
    return;
  }
  const result = applyActivityDelta(useAgentActivityStore.getState().mirror, delta);
  if (result.status === "applied") useAgentActivityStore.setState({ mirror: result.state });
  else if (result.status === "resync") void resyncAgentActivity();
}

/** Reads the whole state again. Several calls at once share one read. */
export function resyncAgentActivity(): Promise<void> {
  if (loading) return loading;
  const from = api();
  if (!from) return Promise.resolve();
  if (retry) clearTimeout(retry);
  retry = null;
  const mine = (reading += 1);
  loading = (async () => {
    // `loading` has to be set before this can end.
    await null;
    let mirror: ActivityMirror | null = null;
    try {
      mirror = mirrorOfSnapshot(await from.snapshot());
    } catch (error) {
      console.warn("[activity] couldn't read what agents are doing", error);
    }
    // Stopped, or started again, meanwhile.
    if (reading !== mine) return;
    loading = null;
    const waiting = held;
    held = [];
    if (!mirror) {
      useAgentActivityStore.setState({ unconfirmed: true });
      const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
      failures += 1;
      if (stop) retry = setTimeout(() => void resyncAgentActivity(), wait);
      return;
    }
    failures = 0;
    useAgentActivityStore.setState({ mirror, unconfirmed: false });
    for (const delta of waiting) receive(delta);
  })();
  return loading;
}

/** Starts the window's one subscription. Safe to call again. */
export function startAgentActivity(): void {
  const from = api();
  if (stop || !from) return;
  const offDelta = from.onDelta(receive);
  const offResumed = from.onResumed(() => void resyncAgentActivity());
  stop = () => {
    offDelta();
    offResumed();
  };
  void resyncAgentActivity();
}

export function stopAgentActivity(): void {
  stop?.();
  stop = null;
  if (retry) clearTimeout(retry);
  retry = null;
  reading += 1;
  loading = null;
  held = [];
  failures = 0;
}

export function useAgentActivity(terminalId: string): PublishedActivity | null {
  return useAgentActivityStore((s) => s.mirror?.byId[terminalId] ?? null);
}
