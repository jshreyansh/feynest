import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  resolveSettingsTab,
  useSettingsModalStore,
} from "../src/stores/settingsModalStore.ts";
import {
  SETTINGS_SEARCH_ITEMS,
  searchSettings,
} from "../src/components/settings/settingsSearch.ts";
import {
  DEFAULT_SHORTCUTS,
  formatShortcut,
  getDefaultShortcuts,
  matchesShortcut,
} from "../src/stores/shortcutStore.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

describe("Track A3: Settings Redesign", () => {
  describe("legacy openSettings(tab) compatibility mapping", () => {
    it("maps legacy tabs to their redesigned pages and drill-ins", () => {
      assert.deepEqual(resolveSettingsTab("features"), {
        page: "notifications",
        subpage: null,
      });
      assert.deepEqual(resolveSettingsTab("host"), {
        page: "phone",
        subpage: "host",
      });
      assert.deepEqual(resolveSettingsTab("shortcuts"), {
        page: "general",
        subpage: "shortcuts",
      });
      assert.deepEqual(resolveSettingsTab("advanced"), {
        page: "general",
        subpage: "advanced",
      });
    });

    it("preserves all canonical pages directly", () => {
      for (const page of [
        "account",
        "general",
        "appearance",
        "notifications",
        "agent",
        "sign-ins",
        "browser",
        "phone",
      ] as const) {
        assert.deepEqual(resolveSettingsTab(page), { page, subpage: null });
      }
    });

    it("updates store state cleanly on openSettings and closeSettings", () => {
      const store = useSettingsModalStore.getState();
      store.openSettings("shortcuts");
      let state = useSettingsModalStore.getState();
      assert.equal(state.open, true);
      assert.equal(state.initialTab, "general");
      assert.equal(state.initialSubpage, "shortcuts");
      const seq1 = state.navigationSeq;

      store.openSettings("host");
      state = useSettingsModalStore.getState();
      assert.equal(state.initialTab, "phone");
      assert.equal(state.initialSubpage, "host");
      assert.ok(state.navigationSeq > seq1);

      store.openSettings("features");
      state = useSettingsModalStore.getState();
      assert.equal(state.initialTab, "notifications");
      assert.equal(state.initialSubpage, null);

      store.closeSettings();
      assert.equal(useSettingsModalStore.getState().open, false);
    });
  });

  describe("settings search index", () => {
    it("returns empty list for blank queries", () => {
      assert.deepEqual(searchSettings(""), []);
      assert.deepEqual(searchSettings("   "), []);
    });

    it("finds every moved, renamed, and drill-in setting via current and legacy terms", () => {
      const expectations: Array<{
        query: string;
        page: string;
        subpage: string | null;
      }> = [
        { query: "WebGL", page: "general", subpage: "advanced" },
        { query: "Notch", page: "notifications", subpage: null },
        { query: "ACP", page: "agent", subpage: null },
        { query: "Compact", page: "general", subpage: "advanced" },
        { query: "Named Harness Profiles", page: "agent", subpage: null },
        { query: "Shortcuts", page: "general", subpage: "shortcuts" },
        { query: "Next needs me", page: "general", subpage: "shortcuts" },
        { query: "Advanced", page: "general", subpage: "advanced" },
        { query: "Pro", page: "account", subpage: null },
        { query: "Billing", page: "account", subpage: null },
        { query: "Voice", page: "account", subpage: null },
        { query: "Storage", page: "account", subpage: null },
        { query: "Invoices", page: "account", subpage: null },
        { query: "Sign-ins", page: "sign-ins", subpage: null },
        { query: "Daemon", page: "agent", subpage: null },
        { query: "Wallpaper", page: "appearance", subpage: null },
        { query: "Match system", page: "appearance", subpage: null },
        { query: "Browser", page: "browser", subpage: null },
        { query: "Host", page: "phone", subpage: "host" },
        { query: "Pull-on-wake", page: "phone", subpage: "host" },
      ];

      assert.ok(
        SETTINGS_SEARCH_ITEMS.length >= 30,
        "search index should cover all settings groups",
      );

      for (const { query, page, subpage } of expectations) {
        const results = searchSettings(query);
        assert.ok(results.length > 0, `expected search results for "${query}"`);
        const hit = results.find((r) => r.page === page && r.subpage === subpage);
        assert.ok(
          hit,
          `expected "${query}" to route to ${page}/${String(subpage)}, got: ${results.map((r) => `${r.page}/${String(r.subpage)}`).join(", ")}`,
        );
      }
    });
  });

  describe("themeStore Match system resolution", () => {
    it("resolves system preference dynamically while keeping explicit light/dark choices untouched", async () => {
      const storage = new Map<string, string>();
      const attrs: Record<string, string> = {};
      let systemDark = true;

      const prevStorage = globalThis.localStorage;
      const prevDocument = globalThis.document;
      const prevWindow = (globalThis as { window?: unknown }).window;

      Object.assign(globalThis, {
        localStorage: {
          getItem: (k: string) => storage.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storage.set(k, v);
          },
          removeItem: (k: string) => storage.delete(k),
        },
        document: {
          documentElement: {
            setAttribute: (k: string, v: string) => {
              attrs[k] = v;
            },
          },
        },
        window: {
          matchMedia: () => ({
            get matches() {
              return systemDark;
            },
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }),
        },
      });

      try {
        const { resolveThemePreference, useThemeStore } = await import(
          "../src/stores/themeStore.ts"
        );

        assert.equal(resolveThemePreference("system", true), "dark");
        assert.equal(resolveThemePreference("system", false), "light");
        assert.equal(resolveThemePreference("light", true), "light");
        assert.equal(resolveThemePreference("dark", false), "dark");

        useThemeStore.getState().setTheme("light");
        assert.equal(useThemeStore.getState().preference, "light");
        assert.equal(useThemeStore.getState().theme, "light");
        assert.equal(storage.get("feynest-theme"), "light");
        assert.equal(attrs["data-theme"], "light");

        // OS scheme change must not override an explicit light choice.
        useThemeStore.getState().syncSystemTheme(true);
        assert.equal(useThemeStore.getState().theme, "light");

        // Switching to "system" tracks OS scheme live.
        systemDark = false;
        useThemeStore.getState().setTheme("system");
        assert.equal(useThemeStore.getState().preference, "system");
        assert.equal(useThemeStore.getState().theme, "light");
        assert.equal(storage.get("feynest-theme"), "system");
        assert.equal(attrs["data-theme"], "light");

        systemDark = true;
        useThemeStore.getState().syncSystemTheme(true);
        assert.equal(useThemeStore.getState().theme, "dark");
        assert.equal(attrs["data-theme"], "dark");

        systemDark = false;
        useThemeStore.getState().syncSystemTheme(false);
        assert.equal(useThemeStore.getState().theme, "light");
        assert.equal(attrs["data-theme"], "light");
      } finally {
        if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
        else globalThis.localStorage = prevStorage;
        if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
        else globalThis.document = prevDocument;
        if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
        else (globalThis as { window?: unknown }).window = prevWindow;
      }
    });
  });

  describe("shortcutStore nextNeedsMe & safety guarantees", () => {
    it("defaults nextNeedsMe to unassigned and safely ignores empty shortcuts", () => {
      assert.equal(DEFAULT_SHORTCUTS.nextNeedsMe, "");
      assert.equal(getDefaultShortcuts("darwin").nextNeedsMe, "");
      assert.equal(getDefaultShortcuts("win32").nextNeedsMe, "");
      assert.equal(formatShortcut("", true), "");
      assert.equal(
        matchesShortcut(
          { key: "n", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false } as KeyboardEvent,
          "",
        ),
        false,
      );
    });

    it("keeps Founder Decision 2 safe legacy API key notice and Report a problem event", () => {
      const signInsSrc = fs.readFileSync(
        path.join(REPO_ROOT, "src/components/settings/SignInsPage.tsx"),
        "utf8",
      );
      assert.match(signInsSrc, /apiKeyConfigured/);
      assert.match(signInsSrc, /clearAgentApiKey/);
      assert.doesNotMatch(signInsSrc, /saveAgentApiKey/);

      const modalSrc = fs.readFileSync(
        path.join(REPO_ROOT, "src/components/SettingsModal.tsx"),
        "utf8",
      );
      assert.match(modalSrc, /feynest:open-bug-report/);
      assert.doesNotMatch(modalSrc, /PROVIDER_PRESETS/);
    });
  });
});
