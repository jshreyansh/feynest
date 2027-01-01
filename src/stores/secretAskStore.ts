/** Commits and pushes stopped for a secret, for the window (electron/secret-shield keeps them). */
import { useMemo } from "react";
import { create } from "zustand";
import type { SecretAsk } from "../../shared/secret-ask";
import { useNotificationStore } from "./notificationStore";

export const useSecretAskStore = create<{ asks: SecretAsk[]; answering: ReadonlySet<string> }>(() => ({ asks: [], answering: new Set() }));

let started = false;
export function startSecretAsks(): () => void {
  if (started || !window.feynest?.secretShield) return () => {};
  started = true;
  let active = true;
  let generation = 0;
  const apply = (asks: SecretAsk[]) => {
    if (!active) return;
    useSecretAskStore.setState({ asks });
  };
  // Subscribe before requesting the initial snapshot so a newer live event is never overwritten.
  const off = window.feynest.secretShield.onChanged((asks) => {
    generation += 1;
    apply(asks);
  });
  const listGen = generation;
  void window.feynest.secretShield
    .list()
    .then((asks) => {
      if (!active || generation !== listGen) return;
      apply(asks);
    })
    .catch(() => {});
  return () => {
    active = false;
    generation += 1;
    started = false;
    off();
  };
}

export function useSecretAsks(terminalId: string): SecretAsk[] {
  const asks = useSecretAskStore((s) => s.asks);
  return useMemo(() => asks.filter((a) => a.terminalId === terminalId), [asks, terminalId]);
}

export async function answerSecretAsk(id: string, decision: "once" | "keep"): Promise<void> {
  if (useSecretAskStore.getState().answering.has(id)) return;
  useSecretAskStore.setState((s) => ({ answering: new Set([...s.answering, id]) }));
  try {
    await window.feynest.secretShield.answer(id, decision);
  } catch (err) {
    useNotificationStore.getState().notify("error", err instanceof Error ? err.message : String(err));
  } finally {
    useSecretAskStore.setState((s) => ({ answering: new Set([...s.answering].filter((x) => x !== id)) }));
  }
}
