import * as Updates from "expo-updates";
import { useEffect, useState } from "react";
import { AppState } from "react-native";

/**
 * Over-the-air updates. On each launch and each return to the app, look for
 * a new JavaScript bundle for this build's runtime. When one has downloaded,
 * offer a restart; otherwise it's used on the next cold start. A change to
 * native code (a new module, a permission) needs a TestFlight build instead:
 * the runtime fingerprint changes, so an update never lands on a binary it
 * doesn't fit.
 */
export function useUpdates(): { ready: boolean; restart: () => void } {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    let busy = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        const found = await Updates.checkForUpdateAsync();
        if (found.isAvailable) {
          const fetched = await Updates.fetchUpdateAsync();
          if (fetched.isNew) setReady(true);
        }
      } catch {
        // No network, or no update service: try again next time.
      } finally {
        busy = false;
      }
    };
    void check();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void check());
    return () => sub.remove();
  }, []);
  return { ready, restart: () => void Updates.reloadAsync() };
}

/** What's running, for Settings: the build's version and which update, if any. */
export function runningUpdate(): { channel: string | null; updateId: string | null; createdAt: Date | null; embedded: boolean } {
  return {
    channel: Updates.channel ?? null,
    updateId: Updates.updateId ?? null,
    createdAt: Updates.createdAt ?? null,
    embedded: Updates.isEmbeddedLaunch,
  };
}
