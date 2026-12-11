import { create } from "zustand";
import type {
  AcpPlatformTarget,
  AcpRegistryCatalog,
  CustomAgentInput,
  CustomAgentRecord,
  CustomAgentsSnapshot,
} from "../../shared/custom-agents";

interface CustomAgentsState {
  agents: CustomAgentRecord[];
  platformTarget: AcpPlatformTarget | null;
  runners: { npx: boolean; uvx: boolean };
  loaded: boolean;
  registry: AcpRegistryCatalog | null;
  registryLoading: boolean;
  registryError: string | null;
  load: () => Promise<void>;
  applySnapshot: (snapshot: CustomAgentsSnapshot) => void;
  saveAgent: (
    input: CustomAgentInput,
  ) => Promise<{ ok: true; agent: CustomAgentRecord } | { ok: false; error: string }>;
  setEnabled: (
    id: string,
    enabled: boolean,
  ) => Promise<{ ok: true; agent: CustomAgentRecord } | { ok: false; error: string }>;
  removeAgent: (id: string) => Promise<boolean>;
  fetchRegistry: (forceRefresh?: boolean) => Promise<void>;
  installFromRegistry: (
    agentId: string,
  ) => Promise<{ ok: true; agent: CustomAgentRecord } | { ok: false; error: string }>;
}

export const useCustomAgentsStore = create<CustomAgentsState>((set) => ({
  agents: [],
  platformTarget: null,
  runners: { npx: false, uvx: false },
  loaded: false,
  registry: null,
  registryLoading: false,
  registryError: null,

  applySnapshot: (snapshot) =>
    set({
      agents: snapshot.agents,
      platformTarget: snapshot.platformTarget,
      runners: snapshot.runners,
      loaded: true,
    }),

  load: async () => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) {
      set({ loaded: true });
      return;
    }
    try {
      const snapshot = await api.list();
      set({
        agents: snapshot.agents,
        platformTarget: snapshot.platformTarget,
        runners: snapshot.runners,
        loaded: true,
      });
    } catch {
      set({ loaded: true });
    }
  },

  saveAgent: async (input) => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) return { ok: false, error: "Custom Agents API is unavailable." };
    const result = await api.save(input);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        agents: snapshot.agents,
        platformTarget: snapshot.platformTarget,
        runners: snapshot.runners,
        loaded: true,
      });
    }
    return result;
  },

  setEnabled: async (id, enabled) => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) return { ok: false, error: "Custom Agents API is unavailable." };
    const result = await api.setEnabled(id, enabled);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        agents: snapshot.agents,
        platformTarget: snapshot.platformTarget,
        runners: snapshot.runners,
        loaded: true,
      });
    }
    return result;
  },

  removeAgent: async (id) => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) return false;
    const result = await api.remove(id);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        agents: snapshot.agents,
        platformTarget: snapshot.platformTarget,
        runners: snapshot.runners,
        loaded: true,
      });
    }
    return result.ok;
  },

  fetchRegistry: async (forceRefresh = false) => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) {
      set({ registryLoading: false, registryError: "Custom Agents API is unavailable." });
      return;
    }
    set({ registryLoading: true, registryError: null });
    try {
      const result = await api.fetchRegistry({ forceRefresh });
      if (result.ok) {
        set({
          registry: result.catalog,
          runners: result.runners,
          registryLoading: false,
          registryError: null,
        });
      } else {
        set({ registryLoading: false, registryError: result.error });
      }
    } catch (error) {
      set({
        registryLoading: false,
        registryError: error instanceof Error ? error.message : String(error),
      });
    }
  },

  installFromRegistry: async (agentId) => {
    const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
    if (!api) return { ok: false, error: "Custom Agents API is unavailable." };
    const result = await api.installFromRegistry(agentId);
    if (result.ok) {
      const snapshot = await api.list();
      set({
        agents: snapshot.agents,
        platformTarget: snapshot.platformTarget,
        runners: snapshot.runners,
        loaded: true,
      });
    }
    return result;
  },
}));

let initialized = false;

export function initCustomAgentsStore(): () => void {
  if (initialized) return () => {};
  initialized = true;
  void useCustomAgentsStore.getState().load();
  const api = typeof window !== "undefined" ? window.feynest?.customAgents : undefined;
  const unsub = api?.onChanged((snapshot) => {
    useCustomAgentsStore.getState().applySnapshot(snapshot);
  });
  return () => {
    unsub?.();
    initialized = false;
  };
}

export function selectEnabledCustomAgents(
  agents: readonly CustomAgentRecord[],
): CustomAgentRecord[] {
  return agents.filter((a) => a.enabled);
}

export function findCustomAgent(
  id: string | undefined | null,
): CustomAgentRecord | undefined {
  if (!id) return undefined;
  return useCustomAgentsStore.getState().agents.find((a) => a.id === id);
}
