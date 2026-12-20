import { useColorScheme } from "react-native";

/**
 * Desktop Feynest's colours (src/index.css): warm stone, light and dark.
 * The phone follows the system setting.
 */
export const palettes = {
  light: {
    bg: "#eae8e4",
    surface: "#f3f2ef",
    surfaceHover: "#e5e3df",
    border: "#dbd8d3",
    text: "#1c1917",
    textSecondary: "#57534e",
    textMuted: "#6b6660",
    textFaint: "#c4c0ba",
    accent: "#44403c",
    accentSoft: "rgba(68, 64, 60, 0.12)",
    accentForeground: "#f3f2ef",
    red: "#dc2626",
    redSoft: "rgba(220, 38, 38, 0.12)",
    amber: "#d97706",
    amberSoft: "rgba(217, 119, 6, 0.12)",
    green: "#16a34a",
    userBubble: "#dedbd6",
    code: "#e2dfda",
  },
  dark: {
    bg: "#1a1918",
    surface: "#222120",
    surfaceHover: "#2a2928",
    border: "#333231",
    text: "#e4e2df",
    textSecondary: "#918e89",
    textMuted: "#7a7773",
    textFaint: "#3e3c39",
    accent: "#c4c0b8",
    accentSoft: "rgba(196, 192, 184, 0.14)",
    accentForeground: "#1a1918",
    red: "#e87272",
    redSoft: "rgba(232, 114, 114, 0.16)",
    amber: "#d4a24e",
    amberSoft: "rgba(212, 162, 78, 0.14)",
    green: "#4ade80",
    userBubble: "#2c2b29",
    code: "#2a2928",
  },
} as const;

export type Palette = (typeof palettes)["light"] | (typeof palettes)["dark"];

export function useTheme(): { c: Palette; dark: boolean } {
  const dark = useColorScheme() === "dark";
  return { c: dark ? palettes.dark : palettes.light, dark };
}

export const type = {
  body: 16,
  small: 14,
  caption: 12,
  title: 17,
  mono: "Menlo",
} as const;
