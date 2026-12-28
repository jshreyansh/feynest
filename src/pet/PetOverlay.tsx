import { Suspense } from "react";
import { createRegisteredLazyView } from "../components/lazyViewHelper";

const LazyPetOverlay = createRegisteredLazyView("pet", () =>
  import("./PetOverlayImpl").then((m) => ({ default: m.PetOverlay })),
);

export function PetOverlay() {
  return (
    <Suspense fallback={null}>
      <LazyPetOverlay />
    </Suspense>
  );
}
