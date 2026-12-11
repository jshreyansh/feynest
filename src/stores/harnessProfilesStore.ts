import { create } from "zustand";
import type {
  HarnessProfile,
  HarnessProfileInput,
  HarnessProfilesSnapshot,
  ModelConnectionInput,
  ModelConnectionView,
  ProfileHarnessId,
} from "../../shared/harness-profiles";

interface HarnessProfilesState {
  connections: ModelConnectionView[];
  profiles: HarnessProfile[];
  encryptionAvailable: boolean;
  loaded: boolean;
  load: () => Promise<void>;
  applySnapshot: (snapshot: HarnessProfilesSnapshot) => void;
  saveConnection: (
    input: ModelConnectionInput,
  ) => Promise<{ ok: true; connection: ModelConnectionView } | { ok: false; error: string }>;
  deleteConnection: (id: string) => Promise<boolean>;
  saveProfile: (
    input: HarnessProfileInput,
  ) => Promise<{ ok: true; profile: HarnessProfile } | { ok: false; error: string }>;
  deleteProfile: (id: string) => Promise<boolean>;
}

const EMPTY_SNAPSHOT: HarnessProfilesSnapshot = {
  connections: [],
  profiles: [],
  encryptionAvailable: false,
};

export const useHarnessProfilesStore = create<HarnessProfilesState>((set) => ({
  ...EMPTY_SNAPSHOT,
  loaded: false,

  applySnapshot: (snapshot) =>
    set({
      connections: snapshot.connections,
      profiles: snapshot.profiles,
      encryptionAvailable: snapshot.encryptionAvailable,
      loaded: true,
    }),

  load: async () => {
    const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
    if (!api) {
      set({ loaded: true });
      return;
    }
    try {
      const snapshot = await api.list();
      set({
        connections: snapshot.connections,
        profiles: snapshot.profiles,
        encryptionAvailable: snapshot.encryptionAvailable,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  saveConnection: async (input) => {
    const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
    if (!api) return { ok: false, error: "Profiles API is unavailable." };
    const result = await api.saveConnection(input);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        connections: snapshot.connections,
        profiles: snapshot.profiles,
        encryptionAvailable: snapshot.encryptionAvailable,
        loaded: true,
      });
    }
    return result;
  },

  deleteConnection: async (id) => {
    const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
    if (!api) return false;
    const result = await api.deleteConnection(id);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        connections: snapshot.connections,
        profiles: snapshot.profiles,
        encryptionAvailable: snapshot.encryptionAvailable,
        loaded: true,
      });
    }
    return result.ok;
  },

  saveProfile: async (input) => {
    const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
    if (!api) return { ok: false, error: "Profiles API is unavailable." };
    const result = await api.saveProfile(input);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        connections: snapshot.connections,
        profiles: snapshot.profiles,
        encryptionAvailable: snapshot.encryptionAvailable,
        loaded: true,
      });
    }
    return result;
  },

  deleteProfile: async (id) => {
    const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
    if (!api) return false;
    const result = await api.deleteProfile(id);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        connections: snapshot.connections,
        profiles: snapshot.profiles,
        encryptionAvailable: snapshot.encryptionAvailable,
        loaded: true,
      });
    }
    return result.ok;
  },
}));

/** Subscribe to main-process profile changes and load initial snapshot. */
export function initHarnessProfilesStore(): () => void {
  void useHarnessProfilesStore.getState().load();
  const api = typeof window !== "undefined" ? window.feynest?.profiles : undefined;
  if (!api?.onChanged) return () => {};
  return api.onChanged((snapshot) => {
    useHarnessProfilesStore.getState().applySnapshot(snapshot);
  });
}

/** Returns enabled Named Profiles, optionally filtered to one harness. */
export function selectEnabledProfiles(
  profiles: readonly HarnessProfile[],
  harnessId?: ProfileHarnessId,
): HarnessProfile[] {
  return profiles.filter(
    (p) => p.enabled && (!harnessId || p.harnessId === harnessId),
  );
}

/** Looks up a profile by id from the current store state. */
export function findHarnessProfile(id: string | undefined | null): HarnessProfile | undefined {
  if (!id) return undefined;
  return useHarnessProfilesStore.getState().profiles.find((p) => p.id === id);
}
