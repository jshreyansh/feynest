import { create } from "zustand";
import type { ITheme } from "@xterm/xterm";

export type Theme = "dark" | "light";
export type ThemePreference = Theme | "system";

interface ThemeStore {
  /** Resolved active theme applied to the DOM and terminals. */
  theme: Theme;
  /** User's chosen preference (`"light"`, `"dark"`, or `"system"`). */
  preference: ThemePreference;
  toggleTheme: () => void;
  /** Set the theme preference directly (including `"system"`). */
  setTheme: (theme: ThemePreference) => void;
  /** Re-resolve when the OS color scheme changes (only affects `"system"`). */
  syncSystemTheme: (prefersDark?: boolean) => void;
}

const STORAGE_KEY = "feynest-theme";

export function getSystemPrefersDark(): boolean {
  try {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches;
    }
  } catch {}
  return true;
}

export function resolveThemePreference(
  preference: ThemePreference,
  systemPrefersDark: boolean = getSystemPrefersDark(),
): Theme {
  if (preference === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return preference;
}

function loadThemePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "dark" || saved === "light" || saved === "system") return saved;
  } catch {}
  return "dark";
}

function applyDocumentTheme(resolved: Theme): Theme {
  try {
    if (typeof document !== "undefined" && document.documentElement) {
      document.documentElement.setAttribute("data-theme", resolved);
    }
  } catch {}
  return resolved;
}

function saveThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, preference);
  } catch {}
}

const initialPreference = loadThemePreference();
const initialTheme = resolveThemePreference(initialPreference);
if (initialTheme === "light") {
  applyDocumentTheme("light");
} else {
  applyDocumentTheme("dark");
}

export const useThemeStore = create<ThemeStore>((set) => ({
  theme: initialTheme,
  preference: initialPreference,
  toggleTheme: () =>
    set((state) => {
      const next: Theme = state.theme === "dark" ? "light" : "dark";
      saveThemePreference(next);
      return {
        preference: next,
        theme: applyDocumentTheme(next),
      };
    }),
  setTheme: (preference) =>
    set(() => {
      saveThemePreference(preference);
      const resolved = resolveThemePreference(preference);
      return {
        preference,
        theme: applyDocumentTheme(resolved),
      };
    }),
  syncSystemTheme: (prefersDark) =>
    set((state) => {
      if (state.preference !== "system") return state;
      const resolved = resolveThemePreference("system", prefersDark);
      if (resolved === state.theme) return state;
      return { theme: applyDocumentTheme(resolved) };
    }),
}));

// Track OS color scheme changes live while preference is `"system"`.
try {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (event: MediaQueryListEvent) => {
      useThemeStore.getState().syncSystemTheme(event.matches);
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      import.meta.hot?.dispose(() => mq.removeEventListener("change", onChange));
    } else if (typeof mq.addListener === "function") {
      mq.addListener(onChange);
      import.meta.hot?.dispose(() => mq.removeListener(onChange));
    }
  }
} catch {}

export const XTERM_THEMES: Record<Theme, ITheme> = {
  dark: {
    background: "#1a1918",
    foreground: "#e4e2df",
    cursor: "#e4e2df",
    cursorAccent: "#1a1918",
    selectionBackground: "rgba(196, 192, 184, 0.25)",
    black: "#1e1d1c",
    red: "#d4685a",
    green: "#6ab07a",
    yellow: "#c9a255",
    blue: "#5b9ef5",
    magenta: "#9b7ad8",
    cyan: "#6cc4b0",
    white: "#d5d3cf",
    brightBlack: "#4e4b48",
    brightRed: "#e87272",
    brightGreen: "#7ec48e",
    brightYellow: "#d4a24e",
    brightBlue: "#7db4f7",
    brightMagenta: "#b196e2",
    brightCyan: "#85d4c2",
    brightWhite: "#f0eeeb",
  },
  light: {
    background: "#f5f4f0",
    foreground: "#1c1917",
    cursor: "#1c1917",
    cursorAccent: "#f5f4f0",
    selectionBackground: "rgba(68, 64, 60, 0.18)",
    black: "#44403c",
    red: "#b91c1c",
    green: "#166534",
    yellow: "#92400e",
    blue: "#1e40af",
    magenta: "#7c3aed",
    cyan: "#0b6158",
    white: "#8a837b",
    brightBlack: "#57534e",
    brightRed: "#b91c1c",
    brightGreen: "#166534",
    brightYellow: "#92400e",
    brightBlue: "#1e3a8a",
    brightMagenta: "#6d28d9",
    brightCyan: "#0d4f4a",
    brightWhite: "#8a837b",
  },
};
