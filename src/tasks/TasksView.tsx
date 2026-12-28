import { Suspense } from "react";
import { createRegisteredLazyView } from "../components/lazyViewHelper";

const LazyTasksView = createRegisteredLazyView("tasks", () =>
  import("./TasksViewImpl").then((m) => ({ default: m.TasksView })),
);

export function TasksView() {
  return (
    <Suspense fallback={null}>
      <LazyTasksView />
    </Suspense>
  );
}
