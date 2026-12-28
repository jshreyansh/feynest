import { Suspense } from "react";
import { useCanvasStore } from "../stores/canvasStore";
import { createRegisteredLazyView } from "./lazyViewHelper";

export interface FileEditorDrawerProps {
  embedded?: { path: string; onClose: () => void };
}

const LazyFileEditorDrawer = createRegisteredLazyView(
  "fileEditor",
  () => import("./FileEditorDrawerImpl").then((m) => ({ default: m.FileEditorDrawer })),
);

export function FileEditorDrawer(props: FileEditorDrawerProps = {}) {
  const drawerPath = useCanvasStore((s) => s.fileEditorPath);
  const path = props.embedded ? props.embedded.path : drawerPath;
  if (!path) return null;
  return (
    <Suspense fallback={null}>
      <LazyFileEditorDrawer {...props} />
    </Suspense>
  );
}
