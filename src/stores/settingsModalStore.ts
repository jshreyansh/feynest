import { create } from "zustand";

export type SettingsPage =
  | "account"
  | "general"
  | "appearance"
  | "notifications"
  | "agent"
  | "sign-ins"
  | "browser"
  | "phone";

export type SettingsSubpage = "shortcuts" | "advanced" | "host" | null;

export type LegacySettingsTab = "features" | "host" | "shortcuts" | "advanced";

export type SettingsTab = SettingsPage | LegacySettingsTab;

export interface ResolvedSettingsRoute {
  page: SettingsPage;
  subpage: SettingsSubpage;
}

/**
 * Maps any current or legacy SettingsTab value to the redesigned Settings route
 * so existing callers (`"features"`, `"host"`, `"shortcuts"`, etc.) keep working.
 */
export function resolveSettingsTab(tab: SettingsTab = "general"): ResolvedSettingsRoute {
  switch (tab) {
    case "features":
      return { page: "notifications", subpage: null };
    case "host":
      return { page: "phone", subpage: "host" };
    case "shortcuts":
      return { page: "general", subpage: "shortcuts" };
    case "advanced":
      return { page: "general", subpage: "advanced" };
    case "account":
    case "general":
    case "appearance":
    case "notifications":
    case "agent":
    case "sign-ins":
    case "browser":
    case "phone":
      return { page: tab, subpage: null };
  }
}

interface SettingsModalStore {
  open: boolean;
  initialTab: SettingsPage;
  initialSubpage: SettingsSubpage;
  navigationSeq: number;
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;
}

export const useSettingsModalStore = create<SettingsModalStore>((set) => ({
  open: false,
  initialTab: "general",
  initialSubpage: null,
  navigationSeq: 0,
  openSettings: (tab = "general") =>
    set((state) => {
      const resolved = resolveSettingsTab(tab);
      return {
        open: true,
        initialTab: resolved.page,
        initialSubpage: resolved.subpage,
        navigationSeq: state.navigationSeq + 1,
      };
    }),
  closeSettings: () => set({ open: false }),
}));
