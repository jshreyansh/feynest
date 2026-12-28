import { useEffect, useMemo } from "react";
import { localeChunkRegistry } from "../../shared/lazy-views";
import { useLocaleStore, type Locale, type LoadedLocaleDictionary } from "../stores/localeStore";
import { en } from "./en";

type Dict = typeof en;

// Cache the merged dictionary per locale + source dictionary reference so
// `useT()` returns a stable reference across renders. Without this, every
// consumer that puts `t` in a useEffect / useCallback / useMemo dep array
// re-runs on every parent render — most visibly in useKeyboardShortcuts,
// which otherwise tears down and re-attaches three capture-phase window
// listeners on every viewport tick.
const mergedCache = new Map<Locale, { source: LoadedLocaleDictionary; merged: Dict }>();

function getMerged(locale: Locale, loadedDict?: LoadedLocaleDictionary): Dict {
  if (locale === "en" || !loadedDict) return en;
  const cached = mergedCache.get(locale);
  if (cached && cached.source === loadedDict) return cached.merged;
  const merged = { ...en, ...loadedDict } as Dict;
  mergedCache.set(locale, { source: loadedDict, merged });
  return merged;
}

export function useT(): Dict {
  const locale = useLocaleStore((s) => s.locale);
  const loadedDict = useLocaleStore((s) => s.loadedDictionaries[locale]);

  useEffect(() => {
    if (locale !== "en" && !loadedDict) {
      void useLocaleStore.getState().ensureLocaleLoaded(locale);
    }
  }, [locale, loadedDict]);

  return useMemo(() => getMerged(locale, loadedDict), [locale, loadedDict]);
}

/** The current language's strings, for code outside React components. */
export function getTranslations(): Dict {
  const state = useLocaleStore.getState();
  const loadedDict = state.loadedDictionaries[state.locale];
  if (state.locale !== "en" && !loadedDict) {
    void state.ensureLocaleLoaded(state.locale);
  }
  return getMerged(state.locale, loadedDict);
}

/** Ensure a secondary locale dictionary chunk is loaded and ready. */
export async function ensureLocaleLoaded(locale: Locale): Promise<Dict> {
  if (locale === "en") return en;
  await useLocaleStore.getState().ensureLocaleLoaded(locale);
  const loadedDict = useLocaleStore.getState().loadedDictionaries[locale];
  return getMerged(locale, loadedDict);
}

export { localeChunkRegistry };
