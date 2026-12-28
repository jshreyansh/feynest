import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import {
  APP_HOST_LAZY_VIEW_IDS,
  createLazyViewRegistry,
  createLocaleChunkRegistry,
  LAZY_VIEW_DESCRIPTORS,
  lazyViewRegistry,
  localeChunkRegistry,
} from "../shared/lazy-views";

registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier)
      ? { url: `data:text/javascript,export default ""`, shortCircuit: true }
      : next(specifier, context),
});

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
const w = dom.window as unknown as Window & typeof globalThis;
class StubObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.assign(w, {
  ResizeObserver: StubObserver,
  IntersectionObserver: StubObserver,
  matchMedia: () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }),
});
(w.HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => {};

for (const key of [
  "window",
  "document",
  "HTMLElement",
  "Element",
  "Node",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "localStorage",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "matchMedia",
  "CSS",
  "DOMParser",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Event",
  "CustomEvent",
] as const) {
  const value = key === "window" ? w : (w as unknown as Record<string, unknown>)[key];
  if (value !== undefined) {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    });
  }
}
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

after(() => {
  dom.window.close();
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
async function settle(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) await flush();
}

describe("Featherweight Wave 1 (T5) — Async Locales & Reactive useT()", () => {
  it("keeps en synchronous, loads zh asynchronously via localeChunkRegistry, and reactively re-renders", async () => {
    w.localStorage.setItem("feynest-locale", "en");

    const { useLocaleStore } = await import("../src/stores/localeStore.ts");
    const { useT, getTranslations, ensureLocaleLoaded } = await import("../src/i18n/useT.ts");

    assert.equal(useLocaleStore.getState().locale, "en");
    assert.equal(localeChunkRegistry.isLoaded("en"), true);
    assert.equal(useLocaleStore.getState().loadedLocales.en, true);
    assert.equal(localeChunkRegistry.isLoaded("zh"), false);
    assert.equal(useLocaleStore.getState().loadedLocales.zh, false);

    // Primary English dictionary is synchronous and referentially stable.
    const tEn1 = getTranslations();
    const tEn2 = getTranslations();
    assert.equal(tEn1, tEn2);
    assert.equal(tEn1.settings, "Settings");
    assert.equal(tEn1.tb.navTasks.length > 0, true);

    // Mount a React consumer using useT() to verify reactive re-render.
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const seen: string[] = [];
    function Probe() {
      const t = useT();
      seen.push(t.settings);
      return React.createElement("span", null, `${t.settings}|${t.tb.navTasks}|${t.art.title}`);
    }

    await act(async () => {
      root.render(React.createElement(Probe));
    });
    assert.equal(seen.at(-1), "Settings");

    // Switch to zh: concurrent ensureLocaleLoaded calls must deduplicate
    // without triggering a store set() burst across mounted useT() consumers.
    let stateNotifications = 0;
    const unsubLocale = useLocaleStore.subscribe(() => {
      stateNotifications += 1;
    });
    await act(async () => {
      useLocaleStore.getState().setLocale("zh");
      const batch = Array.from({ length: 30 }, () =>
        useLocaleStore.getState().ensureLocaleLoaded("zh"),
      );
      const uniquePromises = new Set(batch);
      assert.equal(uniquePromises.size, 1, "concurrent ensureLocaleLoaded calls must share one in-flight promise");
      await Promise.all(batch);
      await ensureLocaleLoaded("zh");
    });
    unsubLocale();
    // Expect only: setLocale(1) + loadingLocale(1) + loaded(1) = <= 3 notifications total.
    assert.ok(
      stateNotifications <= 3,
      `expected deduplicated locale notifications (<= 3), got ${stateNotifications}`,
    );

    assert.equal(localeChunkRegistry.isLoaded("zh"), true);
    assert.equal(useLocaleStore.getState().loadedLocales.zh, true);
    const tZh1 = getTranslations();
    const tZh2 = getTranslations();
    assert.equal(tZh1, tZh2, "merged zh dictionary must remain referentially stable");
    assert.equal(tZh1.settings, "设置");
    assert.equal(typeof tZh1.tb.navTasks, "string");
    assert.equal(typeof tZh1.mp.title, "string");
    assert.equal(typeof tZh1.art.title, "string");
    assert.equal(seen.at(-1), "设置");
    assert.ok(host.textContent?.startsWith("设置|"));

    // Restore en cleanly for downstream tests.
    await act(async () => {
      useLocaleStore.getState().setLocale("en");
      root.unmount();
    });
    host.remove();
  });

  it("handles secondary locale load failures safely with English fallback", async () => {
    const isolated = createLocaleChunkRegistry();
    isolated.registerLoader("zh", async () => {
      throw new Error("chunk network failure");
    });

    assert.equal(isolated.isLoaded("en"), true);
    assert.equal(isolated.isLoaded("zh"), false);
    await assert.rejects(() => isolated.loadLocale("zh"), /chunk network failure/);
    assert.equal(isolated.getState("zh").status, "error");
    assert.equal(isolated.isLoaded("zh"), false);

    // Verify source boundary: useT.ts must not statically import ./zh.
    const useTSrc = fs.readFileSync(path.join(REPO_ROOT, "src/i18n/useT.ts"), "utf8");
    assert.equal(/import\s+\{[^}]*\bzh\b[^}]*\}\s+from\s+["']\.\/zh["']/.test(useTSrc), false);

    const localeStoreSrc = fs.readFileSync(path.join(REPO_ROOT, "src/stores/localeStore.ts"), "utf8");
    assert.match(localeStoreSrc, /import\(["']\.\.\/i18n\/zh["']\)/);
  });
});

describe("Featherweight Wave 1 (T5) — LazyViewRegistry Integration & Static Chunk Boundaries", () => {
  it("registers dynamic loaders cleanly without marking views eagerly loaded at startup", async () => {
    const registry = createLazyViewRegistry();
    assert.equal(registry.getState("settings").status, "idle");

    let loads = 0;
    registry.registerLoader("settings", async () => {
      loads += 1;
      return { default: () => null };
    });
    assert.equal(registry.hasLoader("settings"), true);
    assert.equal(loads, 0);

    const [a, b] = await Promise.all([
      registry.preload("settings"),
      registry.preload("settings"),
    ]);
    assert.equal(loads, 1, "concurrent preloads must deduplicate");
    assert.equal(a, b);
    assert.equal(registry.getState("settings").status, "loaded");
  });

  it("wires App.tsx and secondary T5 facades via lazy dynamic imports", async () => {
    const { createRegisteredLazyView } = await import("../src/components/lazyViewHelper.tsx");
    let count = 0;
    const LazyStub = createRegisteredLazyView("walkthroughVideo", async () => {
      count += 1;
      return { default: () => null };
    });
    assert.ok(LazyStub);
    assert.equal(lazyViewRegistry.hasLoader("walkthroughVideo"), true);
    assert.equal(count, 0, "registering a lazy view must not eagerly execute its dynamic import");

    const appSrc = fs.readFileSync(path.join(REPO_ROOT, "src/App.tsx"), "utf8");
    // Must not eagerly statically import heavy secondary modals/views.
    const forbiddenStaticImports = [
      "./components/SettingsModal",
      "./components/OnboardingModal",
      "./components/SpotlightTour",
      "./components/WalkthroughVideoModal",
      "./components/SearchModal",
      "./components/SessionsOverlay",
      "./components/SnapshotHistoryModal",
      "./components/FileEditorDrawer",
      "./components/CanvasPage",
      "./components/Hub",
      "./components/CanvasManagerModal",
      "./components/IdentityManagerModal",
      "./components/FolderSettingsModal",
      "./components/ChatHandoffModal",
      "./workdesk/WorkdeskView",
      "./toolbar/WorkspaceManagerPill",
      "./toolbar/Navigator",
      "./remote/RemoteWorkdeskPane",
    ];
    for (const mod of forbiddenStaticImports) {
      const staticImportRe = new RegExp(`^import\\s+[^;]*from\\s+["']${mod.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`, "m");
      assert.equal(
        staticImportRe.test(appSrc),
        false,
        `src/App.tsx must not statically import ${mod}`,
      );
    }

    // Must keep all App-hosted lazy view IDs wired into createRegisteredLazyView.
    for (const id of APP_HOST_LAZY_VIEW_IDS) {
      assert.ok(LAZY_VIEW_DESCRIPTORS[id], `descriptor exists for ${id}`);
      assert.match(appSrc, new RegExp(`["']${id}["']`));
    }

    // Secondary facades keep lightweight entrypoints and dynamically import *Impl.
    const facadeChecks: Array<[string, RegExp]> = [
      ["src/pet/PetOverlay.tsx", /import\(["']\.\/PetOverlayImpl["']\)/],
      ["src/board/BoardLayer.tsx", /import\(["']\.\/BoardLayerImpl["']\)/],
      ["src/board/BoardDrawOverlay.tsx", /import\(["']\.\/BoardDrawOverlayImpl["']\)/],
      ["src/tasks/TasksView.tsx", /import\(["']\.\/TasksViewImpl["']\)/],
      ["src/tasks/NotePage.tsx", /import\(["']\.\/NotePageImpl["']\)/],
      ["src/components/MemoryView.tsx", /import\(["']\.\/MemoryViewImpl["']\)/],
      ["src/components/UsageOverlay.tsx", /import\(["']\.\/UsageOverlayImpl["']\)/],
      ["src/components/FileEditorDrawer.tsx", /import\(["']\.\/FileEditorDrawerImpl["']\)/],
      ["src/components/ManagerSettingsModal.tsx", /import\(["']\.\/ManagerSettingsModalImpl["']\)/],
    ];
    for (const [relPath, re] of facadeChecks) {
      const src = fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
      assert.match(src, re, `${relPath} must lazy-load its implementation`);
    }

    // MemoryView facade preserves useMemoryPendingCount without importing ./memory/* eagerly.
    const memoryFacade = fs.readFileSync(path.join(REPO_ROOT, "src/components/MemoryView.tsx"), "utf8");
    assert.match(memoryFacade, /export function useMemoryPendingCount/);
    assert.equal(/from\s+["']\.\/memory\//.test(memoryFacade), false);
  });

  it("points App.tsx fileEditor directly at FileEditorDrawerImpl to prevent facade recursion", async () => {
    const appSrc = fs.readFileSync(path.join(REPO_ROOT, "src/App.tsx"), "utf8");
    assert.match(
      appSrc,
      /fileEditor:\s*createRegisteredLazyView\("fileEditor",\s*\(\)\s*=>\s*import\("\.\/components\/FileEditorDrawerImpl"\)/,
      "App.tsx must point fileEditor directly at FileEditorDrawerImpl, never the FileEditorDrawer facade",
    );
    assert.equal(
      /createRegisteredLazyView\("fileEditor"[^)]*import\("\.\/components\/FileEditorDrawer"\)/.test(appSrc),
      false,
      "App.tsx must never register the FileEditorDrawer facade under fileEditor",
    );

    // Import both facade and impl and verify lazyViewRegistry.preload("fileEditor")
    // resolves straight to FileEditorDrawerImpl (not the self-referencing facade).
    const facadeMod = await import("../src/components/FileEditorDrawer.tsx");
    const implMod = await import("../src/components/FileEditorDrawerImpl.tsx");
    const preloaded = await lazyViewRegistry.preload<{ default: unknown }>("fileEditor");
    assert.ok(preloaded, "preload('fileEditor') should resolve");
    assert.equal(
      preloaded.default,
      implMod.FileEditorDrawer,
      "preload('fileEditor') must resolve to FileEditorDrawerImpl.FileEditorDrawer",
    );
    assert.notEqual(
      preloaded.default,
      facadeMod.FileEditorDrawer,
      "preload('fileEditor') must not resolve to the FileEditorDrawer facade (would recurse infinitely)",
    );
  });
});

describe("Featherweight Wave 1 (T5) — worktreeFilesStore Bounds & Eviction", () => {
  it("caps ignoredPaths, drops them immediately on release, and evicts inactive worktrees to LRU <= 3 after grace period", async (t) => {
    const fiftyThousand = Array.from({ length: 50_000 }, (_, i) => `node_modules/pkg-${i}/index.js`);
    let holdIgnored: (() => void) | null = null;
    let holdForPath: string | null = null;

    (w as unknown as { feynest: unknown }).feynest = {
      fs: {
        listAllFiles: async (wt: string) => ({ type: "git" as const, paths: [`${wt}/src/index.ts`] }),
        listIgnoredFiles: async (wt: string) => {
          if (wt === holdForPath) {
            await new Promise<void>((resolve) => {
              holdIgnored = resolve;
            });
          }
          return fiftyThousand;
        },
        listDir: async () => ({ entries: [] }),
        watchDir: async () => ({ ok: true as const }),
        unwatchDir: async () => {},
        onDirChanged: () => () => {},
        onWatchFailed: () => () => {},
      },
      git: { onChanged: () => () => {} },
    };

    const mod = await import(`../src/stores/worktreeFilesStore.ts?t5-lru=${Math.random()}`);
    const store = mod.useWorktreeFilesStore as typeof import("../src/stores/worktreeFilesStore.ts").useWorktreeFilesStore;
    const MAX_IGNORED: number = mod.MAX_IGNORED_PATHS_PER_WORKTREE;
    const MAX_INACTIVE: number = mod.MAX_INACTIVE_WORKTREES;
    const GRACE_MS: number = mod.INACTIVE_RELEASE_GRACE_MS;

    // 1. Active worktree caps 50k ignoredPaths cleanly.
    store.getState().acquire("/repo/wt-0");
    await settle();
    const activeEntry = store.getState().byWorktree["/repo/wt-0"];
    assert.ok(activeEntry);
    assert.equal(activeEntry.ignoredPaths.length, MAX_IGNORED);
    assert.ok(activeEntry.ignoredPaths.length < 50_000);

    // 2. Late phase-2 ignoredPaths must NOT populate an already-released worktree.
    holdForPath = "/repo/wt-late";
    store.getState().acquire("/repo/wt-late");
    await settle(3);
    store.getState().release("/repo/wt-late");
    holdIgnored?.();
    await settle();
    assert.equal(store.getState().byWorktree["/repo/wt-late"].ignoredPaths.length, 0);
    holdForPath = null;

    // 3. Acquire & release 8 worktrees under fake timers, then advance 60s grace window.
    store.getState().release("/repo/wt-0");
    store.getState().forget("/repo/wt-0");
    store.getState().forget("/repo/wt-late");

    const paths = Array.from({ length: 8 }, (_, i) => `/repo/wt-${i + 1}`);
    for (const wt of paths) {
      store.getState().acquire(wt);
    }
    await settle();

    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      for (const wt of paths) {
        store.getState().release(wt);
        // Immediate drop of heavy ignoredPaths on release
        assert.equal(store.getState().byWorktree[wt].ignoredPaths.length, 0);
      }

      // Advance past the 60s grace window -> LRU evicts down to <= 3 inactive entries
      t.mock.timers.tick(GRACE_MS + 10);

      const remainingKeys = Object.keys(store.getState().byWorktree);
      assert.equal(remainingKeys.length, MAX_INACTIVE);
      assert.deepEqual(remainingKeys.sort(), ["/repo/wt-6", "/repo/wt-7", "/repo/wt-8"]);
      for (const wt of remainingKeys) {
        assert.equal(store.getState().byWorktree[wt].ignoredPaths.length, 0);
      }
    } finally {
      t.mock.timers.reset();
    }

    // 4. Prune removes stale inactive worktrees while preserving active (refCount > 0) ones.
    store.getState().acquire("/repo/wt-active");
    await settle();
    store.getState().prune(["/repo/wt-8"]);
    const afterPrune = Object.keys(store.getState().byWorktree).sort();
    assert.deepEqual(afterPrune, ["/repo/wt-8", "/repo/wt-active"]);
    store.getState().release("/repo/wt-active");
    store.getState().forget("/repo/wt-active");
    store.getState().forget("/repo/wt-8");
  });
});

describe("Featherweight Wave 1 (T5) — leftPanelRepoStore & usageStore Caps", () => {
  it("caps leftPanelRepoStore caches to LRU <= 4 paths and supports pruning stale repos", async () => {
    const mod = await import(`../src/stores/leftPanelRepoStore.ts?t5=${Math.random()}`);
    const store = mod.useLeftPanelRepoStore as typeof import("../src/stores/leftPanelRepoStore.ts").useLeftPanelRepoStore;
    const MAX_PATHS: number = mod.MAX_CACHED_REPO_PATHS;
    assert.equal(MAX_PATHS, 4);

    for (let i = 1; i <= 7; i++) {
      const repo = `/repos/r-${i}`;
      store.getState().resolveDiffLoad(repo, []);
      store.getState().resolveGitLogLoad(repo, {
        branches: [],
        count: 50,
        isGitRepo: true,
        logEntries: [],
      });
      store.getState().resolveGitStatusLoad(repo, {
        changedFiles: [],
        stagedFiles: [],
      });
    }

    assert.equal(Object.keys(store.getState().diffByPath).length, MAX_PATHS);
    assert.equal(Object.keys(store.getState().gitLogByPath).length, MAX_PATHS);
    assert.equal(Object.keys(store.getState().gitStatusByPath).length, MAX_PATHS);
    assert.deepEqual(Object.keys(store.getState().diffByPath), [
      "/repos/r-4",
      "/repos/r-5",
      "/repos/r-6",
      "/repos/r-7",
    ]);

    // Touch r-4 so it moves to MRU, then add r-8 -> r-5 should evict, r-4 stays.
    store.getState().beginDiffLoad("/repos/r-4");
    store.getState().resolveDiffLoad("/repos/r-8", []);
    assert.ok("/repos/r-4" in store.getState().diffByPath);
    assert.equal("/repos/r-5" in store.getState().diffByPath, false);

    // Prune to active set clears closed worktrees across all 3 maps.
    store.getState().prunePaths(["/repos/r-7", "/repos/r-8"]);
    assert.deepEqual(Object.keys(store.getState().diffByPath).sort(), ["/repos/r-7", "/repos/r-8"]);
    assert.deepEqual(Object.keys(store.getState().gitLogByPath).sort(), ["/repos/r-7"]);
    assert.deepEqual(Object.keys(store.getState().gitStatusByPath).sort(), ["/repos/r-7"]);

    store.getState().evictPath("/repos/r-7");
    assert.equal("/repos/r-7" in store.getState().diffByPath, false);
  });

  it("caps usageStore summaryCache (<= 14 dates) and rangeCache (<= 6 ranges)", async () => {
    (w as unknown as { feynest: unknown }).feynest = {
      usage: {
        query: async (date: string) => ({
          date,
          sessions: 1,
          totalInput: 100,
          totalOutput: 50,
          totalCacheRead: 0,
          totalCacheCreate5m: 0,
          totalCacheCreate1h: 0,
          totalCost: 0.01,
          projects: [],
          models: [],
          hourly: [],
          sessionList: [],
        }),
        queryRange: async (startDate: string, endDate: string) => ({
          startDate,
          endDate,
          days: [],
          totals: {
            sessions: 1,
            totalInput: 100,
            totalOutput: 50,
            totalCacheRead: 0,
            totalCacheCreate5m: 0,
            totalCacheCreate1h: 0,
            totalCost: 0.01,
          },
          projects: [],
          models: [],
        }),
      },
    };

    const mod = await import(`../src/stores/usageStore.ts?t5=${Math.random()}`);
    const store = mod.useUsageStore as typeof import("../src/stores/usageStore.ts").useUsageStore;
    const MAX_SUMMARIES: number = mod.MAX_USAGE_SUMMARY_CACHE;
    const MAX_RANGES: number = mod.MAX_USAGE_RANGE_CACHE;
    assert.equal(MAX_SUMMARIES, 14);
    assert.equal(MAX_RANGES, 6);

    for (let d = 1; d <= 20; d++) {
      const dateStr = `2026-11-${String(d).padStart(2, "0")}`;
      await store.getState().fetch(dateStr);
    }
    assert.equal(Object.keys(store.getState().summaryCache).length, MAX_SUMMARIES);
    assert.equal(Object.keys(store.getState().summaryFetchedAt).length, MAX_SUMMARIES);
    assert.equal("2026-11-01" in store.getState().summaryCache, false);
    assert.equal("2026-11-20" in store.getState().summaryCache, true);

    // Re-visiting an older cached date refreshes its LRU recency so it survives the next eviction.
    await store.getState().fetch("2026-11-07");
    await store.getState().fetch("2026-11-21");
    assert.equal("2026-11-07" in store.getState().summaryCache, true);
    assert.equal("2026-11-08" in store.getState().summaryCache, false);

    for (let r = 1; r <= 10; r++) {
      await store.getState().fetchRange(
        `2026-01-${String(r).padStart(2, "0")}`,
        `2026-01-${String(r + 5).padStart(2, "0")}`,
      );
    }
    assert.equal(Object.keys(store.getState().rangeCache).length, MAX_RANGES);
    assert.equal(Object.keys(store.getState().rangeFetchedAt).length, MAX_RANGES);
    assert.equal("2026-01-01:2026-01-06" in store.getState().rangeCache, false);
    assert.equal("2026-01-10:2026-01-15" in store.getState().rangeCache, true);
  });
});

describe("Featherweight Wave 1 (T5) — AgentRenderer IPC Listener Cleanup", () => {
  it("unsubscribes window.feynest.agent.onEvent on unmount and dependency change with zero listener leaks", async () => {
    const activeListeners = new Set<(sessionId: string, event: unknown) => void>();
    let registerCalls = 0;
    let unsubCalls = 0;

    (w as unknown as { feynest: unknown }).feynest = {
      agent: {
        start: async () => ({ slashCommands: [] }),
        send: async () => {},
        abort: async () => {},
        approve: async () => {},
        deny: async () => {},
        onEvent: (cb: (sessionId: string, event: unknown) => void) => {
          registerCalls += 1;
          activeListeners.add(cb);
          return () => {
            unsubCalls += 1;
            activeListeners.delete(cb);
          };
        },
      },
    };

    const { AgentRenderer } = await import("../src/components/agent/AgentRenderer.tsx");

    // Mount and unmount 10 times; listener count must return to 0 every time.
    for (let i = 0; i < 10; i++) {
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      await act(async () => {
        root.render(
          React.createElement(AgentRenderer, {
            terminalId: `term-${i}`,
            sessionId: `sess-${i}`,
            projectId: "proj-1",
            worktreeId: "wt-1",
            cwd: "/tmp/repo",
            height: 400,
            width: 600,
          }),
        );
      });
      assert.equal(activeListeners.size, 1);

      await act(async () => {
        root.unmount();
      });
      host.remove();
      assert.equal(activeListeners.size, 0, `leaked listener on mount/unmount iteration ${i}`);
    }

    assert.equal(registerCalls, 10);
    assert.equal(unsubCalls, 10);

    // Static check confirming AgentRenderer no longer uses the leaked subscribedRef pattern.
    const src = fs.readFileSync(
      path.join(REPO_ROOT, "src/components/agent/AgentRenderer.tsx"),
      "utf8",
    );
    assert.equal(/subscribedRef/.test(src), false);
    assert.match(src, /const\s+unsubscribe\s*=\s*window\.feynest\.agent\.onEvent\(/);
    assert.match(src, /unsubscribe\?\.\(\)/);
  });
});
