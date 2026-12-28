import { Suspense, useEffect, useState } from "react";
import { createRegisteredLazyView } from "./lazyViewHelper";

export type MemoryViewTarget =
  | { mode: "workdesk"; workdeskId: string }
  | { mode: "folder"; folder: string; worktrees: string[] };

export interface MemoryViewProps {
  target: MemoryViewTarget;
  initialHistory?: boolean;
}

const LazyMemoryView = createRegisteredLazyView("memory", () =>
  import("./MemoryViewImpl").then((m) => ({ default: m.MemoryView })),
);

export function MemoryView(props: MemoryViewProps) {
  return (
    <Suspense fallback={null}>
      <LazyMemoryView {...props} />
    </Suspense>
  );
}

/** What waits for the person on a workdesk: agents' held notes and the curator's suggestions. The rail's dot. */
export function useMemoryPendingCount(workdeskId: string | null): number {
  const [pending, setPending] = useState(0);
  const [held, setHeld] = useState(0);
  useEffect(() => {
    const api = window.feynest?.memory;
    if (!workdeskId || !api?.view) return;
    let alive = true;
    const load = () => {
      void api
        .view({ workdeskId })
        .then((data) => alive && setPending(data?.pending.length ?? 0))
        .catch(() => {});
      void window.feynest?.curator
        ?.reviews?.(workdeskId)
        .then((r) => alive && setHeld(r ? r.items.filter((i) => i.state === "held").length : 0))
        .catch(() => {});
    };
    load();
    const off = api.onStoreChanged?.(load);
    const offCurator = window.feynest?.curator?.onChanged?.(load);
    return () => {
      alive = false;
      off?.();
      offCurator?.();
    };
  }, [workdeskId]);
  return pending + held;
}
