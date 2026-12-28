import { lazy, Suspense } from "react";

const LazyNotePage = lazy(() =>
  import("./NotePageImpl").then((m) => ({ default: m.NotePage })),
);

export function NotePage(props: { id: string; onCanvas?: boolean }) {
  return (
    <Suspense fallback={null}>
      <LazyNotePage {...props} />
    </Suspense>
  );
}
