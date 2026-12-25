import { useEffect, useState, useSyncExternalStore } from "react";
import { companionDock, registerCompanionDock, subscribeCompanionDock, type CompanionDock } from "../../voice/companionDock";

/** Says a bottom bar with the companion in it is on screen, for as long as `visible`. */
export function useRegisterCompanionDock(visible: boolean, above = 0): void {
  useEffect(() => (visible ? registerCompanionDock(above) : undefined), [visible, above]);
}

/** One screen's bar can leave just before the next one's arrives: that isn't a reason to float. */
const HANDOVER_MS = 120;

/** Where a minimized call is. In the bar at once; floating only when the bar has really gone. */
export function useCompanionDock(): CompanionDock {
  const now = useSyncExternalStore(subscribeCompanionDock, companionDock);
  const [shown, setShown] = useState(now);
  if (now.docked && shown !== now) setShown(now);
  useEffect(() => {
    if (now.docked) return;
    const t = setTimeout(() => setShown(now), HANDOVER_MS);
    return () => clearTimeout(t);
  }, [now]);
  return now.docked ? now : shown;
}
