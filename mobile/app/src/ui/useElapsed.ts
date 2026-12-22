import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { elapsed } from "../chat/phoneThread";

/**
 * A live "1m 05s" since `startedAt`, ticking once a second while `active`.
 * Only the component that shows it re-renders; it pauses while the app is in the
 * background and catches up the moment it's back. Null when there's no start time.
 */
export function useElapsed(startedAt: number | null | undefined, active = true): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || !startedAt) return;
    setNow(Date.now());
    let timer: ReturnType<typeof setInterval> | null = setInterval(() => setNow(Date.now()), 1000);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") {
        setNow(Date.now());
        if (!timer) timer = setInterval(() => setNow(Date.now()), 1000);
      } else if (timer) {
        clearInterval(timer);
        timer = null;
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [active, startedAt]);
  if (!startedAt || !Number.isFinite(startedAt)) return null;
  return elapsed(Math.max(0, now - startedAt));
}
