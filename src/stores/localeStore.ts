import { create } from "zustand";
import { localeChunkRegistry, type LocaleCode } from "../../shared/lazy-views";

export type Locale = LocaleCode;

export type LoadedLocaleDictionary = Record<string, unknown>;

function getLocalStorage():
  | Pick<Storage, "getItem" | "setItem">
  | null {
  const candidate = (
    globalThis as { localStorage?: { getItem?: unknown; setItem?: unknown } }
  ).localStorage;

  if (
    candidate &&
    typeof candidate.getItem === "function" &&
    typeof candidate.setItem === "function"
  ) {
    return candidate as Pick<Storage, "getItem" | "setItem">;
  }

  return null;
}

function detectLocale(): Locale {
  const saved = getLocalStorage()?.getItem("feynest-locale") ?? null;
  if (saved === "en" || saved === "zh") return saved;
  if (typeof navigator !== "undefined" && navigator.language.startsWith("zh"))
    return "zh";
  return "en";
}

// Register the secondary locale loader on the shared Contract 3 registry so
// `zh` (~229 KB+) is dynamically imported on demand instead of pulled into the
// initial startup bundle. Primary locale `en` remains synchronous and eager.
localeChunkRegistry.registerLoader("zh", async () => {
  const mod = await import("../i18n/zh");
  return mod.zh;
});

interface LocaleStore {
  locale: Locale;
  loadedLocales: Readonly<Record<Locale, boolean>>;
  loadedDictionaries: Partial<Record<Locale, LoadedLocaleDictionary>>;
  loadingLocale: Locale | null;
  loadError: string | null;
  setLocale: (locale: Locale) => void;
  ensureLocaleLoaded: (locale: Locale) => Promise<boolean>;
}

const initialLocale = detectLocale();
const inFlightLocaleLoads = new Map<Locale, Promise<boolean>>();

export const useLocaleStore = create<LocaleStore>((set, get) => ({
  locale: initialLocale,
  loadedLocales: {
    en: true,
    zh: localeChunkRegistry.isLoaded("zh"),
  },
  loadedDictionaries: {},
  loadingLocale: null,
  loadError: null,

  setLocale: (locale) => {
    getLocalStorage()?.setItem("feynest-locale", locale);
    set({ locale });
    if (locale !== "en" && !get().loadedLocales[locale]) {
      void get().ensureLocaleLoaded(locale);
    }
  },

  ensureLocaleLoaded: (locale) => {
    if (locale === "en") return Promise.resolve(true);
    const current = get();
    if (current.loadedLocales[locale] && current.loadedDictionaries[locale]) {
      return Promise.resolve(true);
    }
    const existing = inFlightLocaleLoads.get(locale);
    if (existing) return existing;

    if (current.loadingLocale !== locale || current.loadError !== null) {
      set({ loadingLocale: locale, loadError: null });
    }

    const promise = localeChunkRegistry
      .loadLocale<LoadedLocaleDictionary>(locale)
      .then((dict) => {
        if (!dict) {
          set((state) => ({
            loadingLocale: state.loadingLocale === locale ? null : state.loadingLocale,
            loadError: `Locale "${locale}" loader returned empty dictionary`,
          }));
          return false;
        }
        set((state) => ({
          loadedLocales: { ...state.loadedLocales, [locale]: true },
          loadedDictionaries: { ...state.loadedDictionaries, [locale]: dict },
          loadingLocale: state.loadingLocale === locale ? null : state.loadingLocale,
          loadError: null,
        }));
        return true;
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        set((state) => ({
          loadingLocale: state.loadingLocale === locale ? null : state.loadingLocale,
          loadError: message,
        }));
        return false;
      })
      .finally(() => {
        inFlightLocaleLoads.delete(locale);
      });

    inFlightLocaleLoads.set(locale, promise);
    return promise;
  },
}));

// If the saved or OS locale is a secondary locale (e.g., `zh`), kick off its
// dynamic chunk load immediately in the background while `en` serves as an
// instant synchronous fallback for the first paint.
if (initialLocale !== "en") {
  void useLocaleStore.getState().ensureLocaleLoaded(initialLocale);
}
