/**
 * Contract 3 — Lazy View & Locale Chunk Registry (Track T5 → Track T0).
 *
 * Canonical spec: docs/research/2026-12-29-featherweight-feynest-architecture.md
 * (Sections 1.4, 2.A, 4.3).
 *
 * Inventories every heavy UI view currently bundled eagerly into the 3.92 MB
 * startup chunk (`Board`, `Tasks`, `Memory`, `Settings`, `Pet`, overlays,
 * modals) plus the secondary `zh` locale bundle (~229 KB of the 458 KB i18n
 * payload).
 *
 * In Wave 0, `src/App.tsx` wires into this registry seam with zero behavior
 * change (views render eagerly as before). In Wave 1, Track T5 registers true
 * dynamic `import(...)` loaders against these descriptors and converts each
 * view + secondary locale chunk to on-demand loading without repeatedly
 * modifying `src/App.tsx`.
 */

export const LAZY_VIEW_IDS = [
  "settings",
  "board",
  "tasks",
  "memory",
  "pet",
  "onboarding",
  "spotlightTour",
  "walkthroughVideo",
  "search",
  "sessions",
  "snapshotHistory",
  "fileEditor",
  "canvasPage",
  "hub",
  "canvasManager",
  "identityManager",
] as const;

export type LazyViewId = (typeof LAZY_VIEW_IDS)[number];

export type LazyViewHost =
  | "App"
  | "CanvasPage"
  | "XyFlowCanvas"
  | "FolderToolView"
  | "WorkdeskTab";

export type LazyViewLoadStrategy = "eager" | "on_demand" | "idle_prefetch";

export interface LazyViewDescriptor {
  readonly id: LazyViewId;
  /** Target Vite/Rollup chunk name when T5 splits this view. */
  readonly chunkName: string;
  /** Primary mounting host component. */
  readonly host: LazyViewHost;
  /** Source module path relative to repo root. */
  readonly modulePath: string;
  /** Exported React component symbol name. */
  readonly exportName: string;
  /** Target loading strategy in Wave 1 T5. */
  readonly strategy: LazyViewLoadStrategy;
  /** Wave 0 baseline: true while still eagerly imported before T5 converts it. */
  readonly wave0Eager: boolean;
  readonly description: string;
}

export const LAZY_VIEW_DESCRIPTORS: Readonly<Record<LazyViewId, LazyViewDescriptor>> = Object.freeze({
  settings: Object.freeze({
    id: "settings",
    chunkName: "view-settings",
    host: "App",
    modulePath: "src/components/SettingsModal.tsx",
    exportName: "SettingsModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Settings modal opened from the left rail, command palette, or Cmd+,.",
  }),
  board: Object.freeze({
    id: "board",
    chunkName: "view-board",
    host: "XyFlowCanvas",
    modulePath: "src/board/BoardLayer.tsx",
    exportName: "BoardLayer",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Freehand drawing/sticky board layer and chrome tools on the canvas.",
  }),
  tasks: Object.freeze({
    id: "tasks",
    chunkName: "view-tasks",
    host: "CanvasPage",
    modulePath: "src/tasks/TasksView.tsx",
    exportName: "TasksView",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Task board & detail view opened in CanvasPage or a Grid WorkdeskTab.",
  }),
  memory: Object.freeze({
    id: "memory",
    chunkName: "view-memory",
    host: "FolderToolView",
    modulePath: "src/components/MemoryView.tsx",
    exportName: "MemoryView",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Compounding memory & activity history explorer in FolderToolView.",
  }),
  pet: Object.freeze({
    id: "pet",
    chunkName: "view-pet",
    host: "XyFlowCanvas",
    modulePath: "src/pet/PetOverlay.tsx",
    exportName: "PetOverlay",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Optional canvas companion pet overlay.",
  }),
  onboarding: Object.freeze({
    id: "onboarding",
    chunkName: "view-onboarding",
    host: "App",
    modulePath: "src/components/OnboardingModal.tsx",
    exportName: "OnboardingModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "First-run onboarding modal and replay flow.",
  }),
  spotlightTour: Object.freeze({
    id: "spotlightTour",
    chunkName: "view-onboarding",
    host: "App",
    modulePath: "src/components/SpotlightTour.tsx",
    exportName: "SpotlightTour",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Interactive spotlight tour overlay.",
  }),
  walkthroughVideo: Object.freeze({
    id: "walkthroughVideo",
    chunkName: "view-onboarding",
    host: "App",
    modulePath: "src/components/WalkthroughVideoModal.tsx",
    exportName: "WalkthroughVideoModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Walkthrough video modal.",
  }),
  search: Object.freeze({
    id: "search",
    chunkName: "view-search",
    host: "App",
    modulePath: "src/components/SearchModal.tsx",
    exportName: "SearchModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Global search / command modal.",
  }),
  sessions: Object.freeze({
    id: "sessions",
    chunkName: "view-sessions",
    host: "App",
    modulePath: "src/components/SessionsOverlay.tsx",
    exportName: "SessionsOverlay",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Sessions overlay panel on the canvas.",
  }),
  snapshotHistory: Object.freeze({
    id: "snapshotHistory",
    chunkName: "view-snapshot-history",
    host: "App",
    modulePath: "src/components/SnapshotHistoryModal.tsx",
    exportName: "SnapshotHistoryModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Workspace snapshot history recovery modal.",
  }),
  fileEditor: Object.freeze({
    id: "fileEditor",
    chunkName: "view-file-editor",
    host: "App",
    modulePath: "src/components/FileEditorDrawer.tsx",
    exportName: "FileEditorDrawer",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Slide-over code/file editor drawer.",
  }),
  canvasPage: Object.freeze({
    id: "canvasPage",
    chunkName: "view-canvas-page",
    host: "App",
    modulePath: "src/components/CanvasPage.tsx",
    exportName: "CanvasPage",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Canvas-mode side pane hosting Tasks, Usage, Notes, SessionReader, and FolderToolView.",
  }),
  hub: Object.freeze({
    id: "hub",
    chunkName: "view-hub",
    host: "App",
    modulePath: "src/components/Hub.tsx",
    exportName: "Hub",
    strategy: "idle_prefetch",
    wave0Eager: true,
    description: "Workdesk switcher hub.",
  }),
  canvasManager: Object.freeze({
    id: "canvasManager",
    chunkName: "view-canvas-manager",
    host: "App",
    modulePath: "src/components/CanvasManagerModal.tsx",
    exportName: "CanvasManagerModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Canvas / workdesk manager modal.",
  }),
  identityManager: Object.freeze({
    id: "identityManager",
    chunkName: "view-identity-manager",
    host: "App",
    modulePath: "src/components/IdentityManagerModal.tsx",
    exportName: "IdentityManagerModal",
    strategy: "on_demand",
    wave0Eager: true,
    description: "Browser identity & Chrome profile sync manager modal.",
  }),
});

export const APP_HOST_LAZY_VIEW_IDS = [
  "settings",
  "onboarding",
  "spotlightTour",
  "walkthroughVideo",
  "search",
  "sessions",
  "snapshotHistory",
  "fileEditor",
  "canvasPage",
  "hub",
  "canvasManager",
  "identityManager",
] as const;

export type AppHostLazyViewId = (typeof APP_HOST_LAZY_VIEW_IDS)[number];

// ── Locale Chunk Descriptors (src/i18n/) ─────────────────────────────────────

export const LOCALE_CODES = ["en", "zh"] as const;
export type LocaleCode = (typeof LOCALE_CODES)[number];

export interface LocaleChunkDescriptor {
  readonly locale: LocaleCode;
  readonly chunkName: string;
  /** Primary locale (`en`) ships eagerly; secondary locales (`zh`) load on demand in T5. */
  readonly eager: boolean;
  readonly fallbackLocale?: LocaleCode;
  readonly files: readonly string[];
}

export const LOCALE_CHUNK_DESCRIPTORS: Readonly<Record<LocaleCode, LocaleChunkDescriptor>> = Object.freeze({
  en: Object.freeze({
    locale: "en",
    chunkName: "locale-en",
    eager: true,
    files: Object.freeze([
      "src/i18n/en.ts",
      "src/i18n/artifacts.en.ts",
      "src/i18n/memory.en.ts",
      "src/i18n/phone.en.ts",
      "src/i18n/pro.en.ts",
      "src/i18n/remote.en.ts",
      "src/i18n/tasks.en.ts",
    ]),
  }),
  zh: Object.freeze({
    locale: "zh",
    chunkName: "locale-zh",
    eager: false,
    fallbackLocale: "en",
    files: Object.freeze([
      "src/i18n/zh.ts",
      "src/i18n/artifacts.zh.ts",
      "src/i18n/memory.zh.ts",
      "src/i18n/phone.zh.ts",
      "src/i18n/pro.zh.ts",
      "src/i18n/remote.zh.ts",
      "src/i18n/tasks.zh.ts",
    ]),
  }),
});

// ── Preloader & Registry Seam ────────────────────────────────────────────────

export type LazyChunkStatus = "idle" | "loading" | "loaded" | "error";

export interface LazyChunkState {
  readonly status: LazyChunkStatus;
  readonly loadedAt: number | null;
  readonly error: string | null;
}

export type LazyChunkLoader<T = unknown> = () => Promise<T>;

export interface LazyViewRegistry {
  getDescriptor(id: LazyViewId): LazyViewDescriptor;
  listDescriptors(filter?: {
    host?: LazyViewHost;
    strategy?: LazyViewLoadStrategy;
  }): LazyViewDescriptor[];
  registerLoader<T = unknown>(id: LazyViewId, loader: LazyChunkLoader<T>): void;
  hasLoader(id: LazyViewId): boolean;
  markLoaded(id: LazyViewId, now?: number): void;
  getState(id: LazyViewId): LazyChunkState;
  preload<T = unknown>(id: LazyViewId): Promise<T | null>;
  preloadMany(ids: readonly LazyViewId[]): Promise<void>;
  subscribe(listener: () => void): () => void;
}

const IDLE_STATE: LazyChunkState = Object.freeze({
  status: "idle",
  loadedAt: null,
  error: null,
});

export function createLazyViewRegistry(
  descriptors: Readonly<Record<LazyViewId, LazyViewDescriptor>> = LAZY_VIEW_DESCRIPTORS,
): LazyViewRegistry {
  const loaders = new Map<LazyViewId, LazyChunkLoader<unknown>>();
  const states = new Map<LazyViewId, LazyChunkState>();
  const inFlight = new Map<LazyViewId, Promise<unknown>>();
  const resolvedValues = new Map<LazyViewId, unknown>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const fn of [...listeners]) fn();
  };

  return {
    getDescriptor: (id) => descriptors[id],
    listDescriptors(filter) {
      return (Object.values(descriptors) as LazyViewDescriptor[]).filter((desc) => {
        if (filter?.host && desc.host !== filter.host) return false;
        if (filter?.strategy && desc.strategy !== filter.strategy) return false;
        return true;
      });
    },
    registerLoader(id, loader) {
      loaders.set(id, loader);
    },
    hasLoader: (id) => loaders.has(id),
    markLoaded(id, now = Date.now()) {
      const current = states.get(id);
      if (current?.status === "loaded") return;
      states.set(id, { status: "loaded", loadedAt: now, error: null });
      notify();
    },
    getState: (id) => states.get(id) ?? IDLE_STATE,
    async preload<T = unknown>(id: LazyViewId): Promise<T | null> {
      if (resolvedValues.has(id)) {
        return resolvedValues.get(id) as T;
      }
      const existing = inFlight.get(id);
      if (existing) {
        return (await existing) as T;
      }
      const loader = loaders.get(id);
      if (!loader) {
        return null;
      }
      states.set(id, { status: "loading", loadedAt: null, error: null });
      notify();
      const invokeLoader = (): Promise<unknown> => {
        try {
          return Promise.resolve(loader());
        } catch (err) {
          return Promise.reject(err);
        }
      };
      const promise = invokeLoader()
        .then((value) => {
          resolvedValues.set(id, value);
          states.set(id, { status: "loaded", loadedAt: Date.now(), error: null });
          inFlight.delete(id);
          notify();
          return value;
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          states.set(id, { status: "error", loadedAt: null, error: message });
          inFlight.delete(id);
          notify();
          throw err;
        });
      inFlight.set(id, promise);
      return (await promise) as T;
    },
    async preloadMany(ids) {
      await Promise.all(ids.map((id) => this.preload(id).catch(() => null)));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface LocaleChunkRegistry {
  getDescriptor(locale: LocaleCode): LocaleChunkDescriptor;
  listDescriptors(): LocaleChunkDescriptor[];
  registerLoader<T = unknown>(locale: LocaleCode, loader: LazyChunkLoader<T>): void;
  markLoaded(locale: LocaleCode, now?: number): void;
  isLoaded(locale: LocaleCode): boolean;
  getState(locale: LocaleCode): LazyChunkState;
  loadLocale<T = unknown>(locale: LocaleCode): Promise<T | null>;
}

export function createLocaleChunkRegistry(
  descriptors: Readonly<Record<LocaleCode, LocaleChunkDescriptor>> = LOCALE_CHUNK_DESCRIPTORS,
): LocaleChunkRegistry {
  const loaders = new Map<LocaleCode, LazyChunkLoader<unknown>>();
  const states = new Map<LocaleCode, LazyChunkState>();
  const inFlight = new Map<LocaleCode, Promise<unknown>>();
  const resolved = new Map<LocaleCode, unknown>();

  for (const desc of Object.values(descriptors) as LocaleChunkDescriptor[]) {
    if (desc.eager) {
      states.set(desc.locale, { status: "loaded", loadedAt: 0, error: null });
    }
  }

  return {
    getDescriptor: (locale) => descriptors[locale],
    listDescriptors: () => Object.values(descriptors) as LocaleChunkDescriptor[],
    registerLoader(locale, loader) {
      loaders.set(locale, loader);
    },
    markLoaded(locale, now = Date.now()) {
      states.set(locale, { status: "loaded", loadedAt: now, error: null });
    },
    isLoaded: (locale) => states.get(locale)?.status === "loaded",
    getState: (locale) => states.get(locale) ?? IDLE_STATE,
    async loadLocale<T = unknown>(locale: LocaleCode): Promise<T | null> {
      if (resolved.has(locale)) return resolved.get(locale) as T;
      const pending = inFlight.get(locale);
      if (pending) return (await pending) as T;
      const loader = loaders.get(locale);
      if (!loader) return null;
      states.set(locale, { status: "loading", loadedAt: null, error: null });
      const invokeLoader = (): Promise<unknown> => {
        try {
          return Promise.resolve(loader());
        } catch (err) {
          return Promise.reject(err);
        }
      };
      const promise = invokeLoader()
        .then((dict) => {
          resolved.set(locale, dict);
          states.set(locale, { status: "loaded", loadedAt: Date.now(), error: null });
          inFlight.delete(locale);
          return dict;
        })
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          states.set(locale, { status: "error", loadedAt: null, error: message });
          inFlight.delete(locale);
          throw err;
        });
      inFlight.set(locale, promise);
      return (await promise) as T;
    },
  };
}

/** Default shared view registry consumed by `src/App.tsx` (Wave 0) and Track T5 (Wave 1). */
export const lazyViewRegistry = createLazyViewRegistry();

/** Default shared locale chunk registry consumed by `src/i18n/` (Track T5, Wave 1). */
export const localeChunkRegistry = createLocaleChunkRegistry();
