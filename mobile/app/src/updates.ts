import * as Updates from "expo-updates";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

/**
 * Monotonic OTA release metadata bundled in JavaScript so the user can tell
 * immediately in Settings which over-the-air update is running.
 * Bump `number`, `tag`, `date`, and `summary` on every EAS OTA publish.
 */
export const OTA_RELEASE = {
  number: 28,
  tag: "0.2.0-ota.28",
  date: "22 Dec 2026",
  summary: "Concierge upgrade: feathered Siri-style Liquid Glass orb, 3-state orb/half/full live scrollable transcript with inline tool chips, full multi-device command suite across Production & Dev Macs (devices, workdesks, threads, tasks, schedules, artifacts, start_task, switch_view), dedicated Settings → Concierge page, and free on-device Auto-announce asks by default",
} as const;

export type UpdatePhase = "idle" | "checking" | "downloading" | "ready" | "up-to-date" | "error" | "dev";

export interface UpdatesState {
  phase: UpdatePhase;
  ready: boolean;
  dismissedToast: boolean;
  lastCheckedAt: number | null;
  error: string | null;
}

const initialState: UpdatesState = {
  phase: __DEV__ || !Updates.isEnabled ? "dev" : "idle",
  ready: false,
  dismissedToast: false,
  lastCheckedAt: null,
  error: null,
};

let state: UpdatesState = initialState;
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let autoStarted = false;
let autoRefCount = 0;
let appStateSub: { remove: () => void } | null = null;

function setState(patch: Partial<UpdatesState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): UpdatesState {
  return state;
}

async function runCheck(opts: { manual: boolean }): Promise<void> {
  if (__DEV__ || !Updates.isEnabled) {
    if (opts.manual) {
      setState({ phase: "dev", lastCheckedAt: Date.now(), error: null });
    }
    return;
  }
  if (state.ready) {
    if (opts.manual) {
      setState({ phase: "ready", dismissedToast: false, lastCheckedAt: Date.now(), error: null });
    }
    return;
  }
  if (!opts.manual && state.lastCheckedAt && Date.now() - state.lastCheckedAt < 20_000) {
    return;
  }
  if (inflight) return inflight;

  inflight = (async () => {
    setState({ phase: "checking", error: null });
    try {
      const found = await Updates.checkForUpdateAsync();
      if (found.isAvailable) {
        setState({ phase: "downloading", error: null });
        const fetched = await Updates.fetchUpdateAsync();
        if (fetched.isNew) {
          setState({
            phase: "ready",
            ready: true,
            dismissedToast: false,
            lastCheckedAt: Date.now(),
            error: null,
          });
          return;
        }
      }
      setState({
        phase: opts.manual ? "up-to-date" : "idle",
        lastCheckedAt: Date.now(),
        error: null,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reach update service.";
      setState({
        phase: opts.manual ? "error" : "idle",
        lastCheckedAt: Date.now(),
        error: opts.manual ? msg : null,
      });
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

/**
 * Start automatic OTA checks on launch and when returning to the foreground.
 * Safe to call from the root layout; returns a cleanup callback.
 */
export function startUpdatesAutoCheck(): () => void {
  autoRefCount += 1;
  if (!autoStarted) {
    autoStarted = true;
    void runCheck({ manual: false });
    appStateSub = AppState.addEventListener("change", (next) => {
      if (next === "active") void runCheck({ manual: false });
    });
  }
  return () => {
    autoRefCount = Math.max(0, autoRefCount - 1);
    if (autoRefCount === 0) {
      autoStarted = false;
      appStateSub?.remove();
      appStateSub = null;
    }
  };
}

/** Explicitly check and download an OTA update (used by Settings). */
export function checkForUpdateNow(): Promise<void> {
  return runCheck({ manual: true });
}

/** Reload the JS bundle to apply a downloaded OTA update. */
export async function restartToApplyUpdate(): Promise<void> {
  if (__DEV__ || !Updates.isEnabled) return;
  try {
    await Updates.reloadAsync();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Couldn't restart to apply update.";
    setState({ phase: "error", error: msg });
  }
}

/** Hide the floating toast while keeping the Restart button in Settings. */
export function dismissUpdateToast(): void {
  setState({ dismissedToast: true });
}

/** Reactive OTA state for Settings, the floating toast, and sidebar indicators. */
export function useUpdatesState(): UpdatesState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Legacy hook preserved for compatibility. */
export function useUpdates(): { ready: boolean; restart: () => void } {
  const s = useUpdatesState();
  return { ready: s.ready, restart: () => void restartToApplyUpdate() };
}

/** What's running, for Settings: the build's version and which OTA update is active. */
export function runningUpdate(): {
  otaNumber: number;
  otaTag: string;
  otaDate: string;
  otaSummary: string;
  channel: string | null;
  updateId: string | null;
  shortId: string | null;
  createdAt: Date | null;
  embedded: boolean;
  runtimeVersion: string | null;
} {
  const updateId = Updates.updateId ?? null;
  return {
    otaNumber: OTA_RELEASE.number,
    otaTag: OTA_RELEASE.tag,
    otaDate: OTA_RELEASE.date,
    otaSummary: OTA_RELEASE.summary,
    channel: Updates.channel ?? null,
    updateId,
    shortId: updateId ? updateId.slice(0, 8) : null,
    createdAt: Updates.createdAt ?? null,
    embedded: Updates.isEmbeddedLaunch,
    runtimeVersion: Updates.runtimeVersion ?? null,
  };
}
