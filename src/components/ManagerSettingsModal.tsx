import { lazy, Suspense } from "react";

const LazyManagerSettingsModal = lazy(() =>
  import("./ManagerSettingsModalImpl").then((m) => ({
    default: m.ManagerSettingsModal,
  })),
);

export function ManagerSettingsModal(props: {
  open: boolean;
  onClose: () => void;
}) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <LazyManagerSettingsModal {...props} />
    </Suspense>
  );
}
