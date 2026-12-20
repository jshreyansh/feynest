import { useEffect, useState } from "react";
import { create } from "zustand";
import type { ArtifactSummary, ArtifactsChanged } from "../../shared/artifacts";

/**
 * Each workdesk's artifacts, as main finds them in its folders
 * (electron/artifacts.ts). Kept current from `artifacts:changed`, which main
 * sends when its watcher, an agent's tool or the person changes one.
 * `stamps` moves on for each artifact that changed, so its tile and full
 * view reload.
 */
interface ArtifactsState {
  byWorkdesk: Record<string, ArtifactSummary[]>;
  loading: Record<string, boolean>;
  stamps: Record<string, number>;
  load: (workdeskId: string) => Promise<void>;
  /** One artifact, fresh from main (after a save, a restore or the switch). */
  refresh: (key: string) => Promise<ArtifactSummary | null>;
}

let subscribed = false;
const inFlight = new Map<string, Promise<void>>();

export const useArtifactsStore = create<ArtifactsState>((set) => ({
  byWorkdesk: {},
  loading: {},
  stamps: {},
  load: (workdeskId) => {
    subscribe();
    const running = inFlight.get(workdeskId);
    if (running) return running;
    const api = window.feynest?.artifacts;
    if (!api) return Promise.resolve();
    set((s) => ({ loading: { ...s.loading, [workdeskId]: true } }));
    const run = api
      .list(workdeskId)
      .then((list) => set((s) => ({ byWorkdesk: { ...s.byWorkdesk, [workdeskId]: list } })))
      .catch((err) => console.warn("[artifacts] list failed:", err))
      .finally(() => {
        inFlight.delete(workdeskId);
        set((s) => ({ loading: { ...s.loading, [workdeskId]: false } }));
      });
    inFlight.set(workdeskId, run);
    return run;
  },
  refresh: async (key) => {
    const found = await window.feynest?.artifacts.get(key).catch(() => null);
    if (!found) return null;
    set((s) => ({
      byWorkdesk: Object.fromEntries(Object.entries(s.byWorkdesk).map(([w, list]) => [w, list.map((a) => (a.key === key ? found : a))])),
      stamps: { ...s.stamps, [key]: (s.stamps[key] ?? 0) + 1 },
    }));
    return found;
  },
}));

function subscribe() {
  if (subscribed || !window.feynest?.artifacts) return;
  subscribed = true;
  window.feynest.artifacts.onChanged((change: ArtifactsChanged) => {
    const { byWorkdesk, load } = useArtifactsStore.getState();
    useArtifactsStore.setState((s) => {
      const stamps = { ...s.stamps };
      for (const key of change.keys) stamps[key] = (stamps[key] ?? 0) + 1;
      return { stamps };
    });
    const which = change.workdeskId ? [change.workdeskId] : Object.keys(byWorkdesk);
    for (const w of which) if (w in byWorkdesk) void load(w);
  });
}

const NONE: ArtifactSummary[] = [];

/** A workdesk's artifacts, loading them the first time they're asked for. */
export function useArtifacts(workdeskId: string | null): { list: ArtifactSummary[]; loading: boolean; loaded: boolean } {
  const list = useArtifactsStore((s) => (workdeskId ? s.byWorkdesk[workdeskId] : undefined));
  const loading = useArtifactsStore((s) => (workdeskId ? !!s.loading[workdeskId] : false));
  useEffect(() => {
    if (workdeskId && !useArtifactsStore.getState().byWorkdesk[workdeskId]) void useArtifactsStore.getState().load(workdeskId);
  }, [workdeskId]);
  return { list: list ?? NONE, loading, loaded: list !== undefined };
}

/** How many artifacts a folder (or worktree) keeps: the navigator's count. */
export function useArtifactCount(workdeskId: string | null, folder: string | null): number {
  const { list } = useArtifacts(workdeskId);
  if (!folder) return 0;
  const want = folder.replace(/\/+$/, "");
  return list.filter((a) => a.place.kind === "folder" && a.place.folder.replace(/\/+$/, "") === want).length;
}

/** The artifact a tile's manifest path names, from the list or asked of main. */
export function useArtifactAt(workdeskId: string | null, manifestPath: string): { artifact: ArtifactSummary | null; stamp: number; settled: boolean } {
  const { list, loaded } = useArtifacts(workdeskId);
  const listed = list.find((a) => a.manifestPath === manifestPath) ?? null;
  // Not in the list yet (made a moment ago, or named by another path to the same folder): ask main.
  const [asked, setAsked] = useState<{ path: string; found: ArtifactSummary | null } | null>(null);
  useEffect(() => {
    if (!loaded || listed || !workdeskId || asked?.path === manifestPath) return;
    let live = true;
    void window.feynest?.artifacts.inspect(manifestPath, workdeskId).then((found) => {
      if (!live) return;
      setAsked({ path: manifestPath, found });
      if (found) void useArtifactsStore.getState().load(workdeskId);
    });
    return () => { live = false; };
  }, [loaded, listed, workdeskId, manifestPath, asked?.path]);
  const artifact = listed ?? (asked?.path === manifestPath ? asked.found : null);
  const stamp = useArtifactsStore((s) => (artifact ? (s.stamps[artifact.key] ?? 0) : 0));
  return { artifact, stamp, settled: loaded && (!!listed || asked?.path === manifestPath) };
}
