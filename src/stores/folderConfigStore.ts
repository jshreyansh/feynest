import { create } from "zustand";
import {
  normalizeFolderKey,
  type EffectiveFolderConfig,
  type LocalFolderSettings,
} from "../../shared/folder-config";

export type FolderSettingsTab = "defaults" | "scripts";

interface FolderConfigStoreState {
  configs: Record<string, EffectiveFolderConfig>;
  loading: Record<string, boolean>;
  modal: { folderPath: string; projectName: string; isGit: boolean; tab: FolderSettingsTab } | null;

  getCached: (folderPath: string) => EffectiveFolderConfig | undefined;
  load: (folderPath: string, force?: boolean) => Promise<EffectiveFolderConfig | null>;
  save: (folderPath: string, settings: LocalFolderSettings) => Promise<EffectiveFolderConfig | null>;
  reset: (folderPath: string) => Promise<EffectiveFolderConfig | null>;
  trust: (
    folderPath: string,
    expectedHash: string,
  ) => Promise<{ ok: true; config: EffectiveFolderConfig } | { ok: false; error: string }>;
  exportRepo: (
    folderPath: string,
  ) => Promise<
    { ok: true; filePath: string; config: EffectiveFolderConfig } | { ok: false; error: string }
  >;

  openModal: (params: {
    folderPath: string;
    projectName: string;
    isGit: boolean;
    tab?: FolderSettingsTab;
  }) => void;
  closeModal: () => void;
}

const inFlightLoads = new Map<string, Promise<EffectiveFolderConfig | null>>();

export const useFolderConfigStore = create<FolderConfigStoreState>((set, get) => ({
  configs: {},
  loading: {},
  modal: null,

  getCached: (folderPath) => get().configs[normalizeFolderKey(folderPath)],

  load: async (folderPath, force = false) => {
    const key = normalizeFolderKey(folderPath);
    if (!key) return null;
    if (!force) {
      const existing = get().configs[key];
      if (existing) return existing;
    }
    const inflight = inFlightLoads.get(key);
    if (inflight && !force) return inflight;

    const api = window.feynest?.folderConfig;
    if (!api) return null;

    set((s) => ({ loading: { ...s.loading, [key]: true } }));
    const promise = api
      .get(folderPath)
      .then((cfg) => {
        set((s) => ({
          configs: { ...s.configs, [key]: cfg },
          loading: { ...s.loading, [key]: false },
        }));
        return cfg;
      })
      .catch((err) => {
        console.error("[folderConfigStore] failed to load config:", err);
        set((s) => ({ loading: { ...s.loading, [key]: false } }));
        return null;
      })
      .finally(() => {
        if (inFlightLoads.get(key) === promise) inFlightLoads.delete(key);
      });

    inFlightLoads.set(key, promise);
    return promise;
  },

  save: async (folderPath, settings) => {
    const api = window.feynest?.folderConfig;
    if (!api) return null;
    const key = normalizeFolderKey(folderPath);
    const updated = await api.save(folderPath, settings);
    set((s) => ({ configs: { ...s.configs, [key]: updated } }));
    return updated;
  },

  reset: async (folderPath) => {
    const api = window.feynest?.folderConfig;
    if (!api) return null;
    const key = normalizeFolderKey(folderPath);
    const updated = await api.reset(folderPath);
    set((s) => ({ configs: { ...s.configs, [key]: updated } }));
    return updated;
  },

  trust: async (folderPath, expectedHash) => {
    const api = window.feynest?.folderConfig;
    if (!api) return { ok: false, error: "Folder config API unavailable." };
    const key = normalizeFolderKey(folderPath);
    const res = await api.trust(folderPath, expectedHash);
    if (res.ok) {
      set((s) => ({ configs: { ...s.configs, [key]: res.config } }));
    }
    return res;
  },

  exportRepo: async (folderPath) => {
    const api = window.feynest?.folderConfig;
    if (!api) return { ok: false, error: "Folder config API unavailable." };
    const key = normalizeFolderKey(folderPath);
    const res = await api.exportRepo(folderPath);
    if (res.ok) {
      set((s) => ({ configs: { ...s.configs, [key]: res.config } }));
    }
    return res;
  },

  openModal: ({ folderPath, projectName, isGit, tab = "defaults" }) => {
    set({ modal: { folderPath, projectName, isGit, tab } });
    void get().load(folderPath, true);
  },

  closeModal: () => set({ modal: null }),
}));
