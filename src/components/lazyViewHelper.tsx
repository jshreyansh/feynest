import {
  lazy,
  Suspense,
  useRef,
  type ComponentType,
  type LazyExoticComponent,
  type ReactNode,
} from "react";
import { lazyViewRegistry, type LazyViewId } from "../../shared/lazy-views";

/**
 * Creates a `React.lazy` component registered on `lazyViewRegistry`
 * (`shared/lazy-views.ts` Contract 3) so on-demand rendering and explicit
 * preloading share one deduplicated dynamic `import(...)` promise and
 * lifecycle state (`idle` → `loading` → `loaded` / `error`).
 */
export function createRegisteredLazyView<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  T extends ComponentType<any> = ComponentType<Record<string, never>>,
>(
  id: LazyViewId,
  importer: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  lazyViewRegistry.registerLoader(id, importer);
  return lazy(async () => {
    const mod = await lazyViewRegistry.preload<{ default: T }>(id);
    if (mod) return mod;
    return importer();
  });
}

/**
 * Latch hook: returns `false` until `isOpen` becomes `true` for the first time,
 * then remains `true` so exit animations (`usePanelPresence`) and focus-restore
 * effects continue to run intact after closing while avoiding chunk fetches on boot.
 */
export function useMountOnceOpened(isOpen: boolean): boolean {
  const openedRef = useRef(isOpen);
  if (isOpen) openedRef.current = true;
  return openedRef.current;
}

export function LazyBoundary({
  children,
  fallback = null,
}: {
  children: ReactNode;
  fallback?: ReactNode;
}) {
  return <Suspense fallback={fallback}>{children}</Suspense>;
}
