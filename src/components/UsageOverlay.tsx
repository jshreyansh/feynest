import { lazy, Suspense } from "react";

const LazyUsageView = lazy(() =>
  import("./UsageOverlayImpl").then((m) => ({ default: m.UsageView })),
);

export function UsageView() {
  return (
    <Suspense fallback={null}>
      <LazyUsageView />
    </Suspense>
  );
}
