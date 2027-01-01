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
  const take = (asks: SecretAsk[]) => useSecretAskStore.setState({ asks });
  void window.feynest.secretShield.list().then(take);
  const off = window.feynest.secretShield.onChanged(take);
  return () => {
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
