import { useCallback, useEffect, useRef, useState } from "react";
import type { CuratorNightlyState } from "../../../shared/curator";

/**
 * The curator's nightly tidy for a workdesk: its settings and its diffs, kept
 * fresh as the curator or the memory store changes. `failed` when Feynest
 * couldn't read it; `state` is then null.
 */
export function useNightlyTidy(workdeskId: string | null): { state: CuratorNightlyState | null; failed: boolean; reload: () => Promise<void> } {
  const [state, setState] = useState<CuratorNightlyState | null>(null);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const reload = useCallback(async () => {
    const current = ++generation.current;
    let next: CuratorNightlyState | null = null;
    let bad = false;
    try {
      next = (await window.feynest?.curator?.nightlyStatus?.(workdeskId)) ?? null;
    } catch (e) {
      console.warn("[memory] nightly tidy status failed", e);
      bad = true;
    }
    if (current !== generation.current) return;
    setState(next);
    setFailed(bad || !next);
  }, [workdeskId]);
  useEffect(() => {
    setState(null);
    setFailed(false);
    void reload();
    const again = () => void reload();
    const offA = window.feynest?.curator?.onChanged?.(again);
    const offB = window.feynest?.memory?.onStoreChanged?.(again);
    return () => {
      ++generation.current;
      offA?.();
      offB?.();
    };
  }, [reload]);
  return { state, failed, reload };
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
