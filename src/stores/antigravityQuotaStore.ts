import { create } from "zustand";
import type { AntigravityQuotaGroup } from "../types";

interface AntigravityQuotaStore {
  groups: AntigravityQuotaGroup[] | null;
  loading: boolean;
  error: "rate_limited" | "unavailable" | null;
  fetch: () => Promise<void>;
}

export const useAntigravityQuotaStore = create<AntigravityQuotaStore>((set, get) => ({
  groups: null,
  loading: false,
  error: null,

  fetch: async () => {
    if (get().loading) return;
    if (!window.feynest?.antigravityQuota) return;

    set({ loading: true });

    try {
      const result = await window.feynest.antigravityQuota.fetch();
      if (result.ok) {
        set({ groups: result.groups, loading: false, error: null });
      } else {
        set({ loading: false, error: result.rateLimited ? "rate_limited" : "unavailable" });
      }
    } catch {
      set({ loading: false, error: "unavailable" });
    }
  },
}));
