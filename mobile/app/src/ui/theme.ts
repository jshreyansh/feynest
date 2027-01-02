import { useColorScheme } from "react-native";
import type { MobileAgent } from "../../../../shared/mobile-protocol";
import type { OrbPaletteId } from "../voice/companion";

/**
 * Feynest's monochrome black-and-white palette: pure obsidian, graphite,
 * silver, and crisp white with subtle depth hierarchy and zero orange accents.
 */
export const palettes = {
  light: {
    bg: "#f5f5f7",
    drawerBg: "#ebebf0",
    surface: "#ffffff",
    surfaceElevated: "#ffffff",
    assistantCard: "#ffffff",
    surfaceHover: "#e4e4e7",
    border: "rgba(0, 0, 0, 0.11)",
    borderSubtle: "rgba(0, 0, 0, 0.065)",
    text: "#09090b",
    textSecondary: "#52525b",
    textMuted: "#71717a",
    textFaint: "#d4d4d8",
    accent: "#09090b",
    accentSoft: "rgba(9, 9, 11, 0.065)",
    accentForeground: "#ffffff",
    warmAccent: "#09090b",
    warmAccentSoft: "rgba(9, 9, 11, 0.075)",
    red: "#dc2626",
    redSoft: "rgba(220, 38, 38, 0.10)",
    amber: "#d97706",
    amberInk: "#92400e",
    amberSoft: "rgba(217, 119, 6, 0.11)",
    green: "#16a34a",
    greenInk: "#166534",
    greenSoft: "rgba(22, 163, 74, 0.12)",
    blue: "#3f7fe0",
    userBubble: "#18181b",
    userBubbleBorder: "rgba(0, 0, 0, 0.14)",
    userBubbleText: "#ffffff",
    code: "#ececef",
    codeBg: "#f2f2f5",
    codeHeader: "#e7e7ec",
    glassFallback: "rgba(255, 255, 255, 0.84)",
    /** Clear glass before iOS 26: a whisper of tint, a bright rim and a top sheen, not a frosted slab. */
    glassClearFallback: "rgba(255, 255, 255, 0.18)",
    glassClearRim: "rgba(255, 255, 255, 0.72)",
    glassClearSheen: "#ffffff",
    glassCard: "rgba(255, 255, 255, 0.76)",
    glassBorder: "rgba(0, 0, 0, 0.08)",
    glassTint: "rgba(255, 255, 255, 0.45)",
    glassTintRed: "rgba(220, 38, 38, 0.10)",
    glassTintAmber: "rgba(9, 9, 11, 0.06)",
    /** Onboarding: the small label over each headline, and the light behind the glass. */
    onboardingKicker: "#92600a",
    onboardingGlowCool: "#8fb0ea",
    onboardingGlowWarm: "#efc48f",
  },
  dark: {
    bg: "#09090b",
    drawerBg: "#040405",
    surface: "#141416",
    surfaceElevated: "#1c1c1f",
    assistantCard: "#151517",
    surfaceHover: "#26262a",
    border: "rgba(255, 255, 255, 0.12)",
    borderSubtle: "rgba(255, 255, 255, 0.07)",
    text: "#f5f5f7",
    textSecondary: "#a1a1aa",
    textMuted: "#71717a",
    textFaint: "#3f3f46",
    accent: "#ffffff",
    accentSoft: "rgba(255, 255, 255, 0.095)",
    accentForeground: "#09090b",
    warmAccent: "#ffffff",
    warmAccentSoft: "rgba(255, 255, 255, 0.10)",
    red: "#f87171",
    redSoft: "rgba(248, 113, 113, 0.14)",
    amber: "#ffd60a",
    amberInk: "#ffd60a",
    amberSoft: "rgba(255, 214, 10, 0.14)",
    green: "#30d158",
    greenInk: "#30d158",
    greenSoft: "rgba(48, 209, 88, 0.14)",
    blue: "#8ab4f8",
    userBubble: "#232327",
    userBubbleBorder: "rgba(255, 255, 255, 0.11)",
    userBubbleText: "#fafafa",
    code: "#1e1e22",
    codeBg: "#121214",
    codeHeader: "#1b1b1f",
    glassFallback: "rgba(22, 22, 25, 0.84)",
    glassClearFallback: "rgba(30, 30, 34, 0.22)",
    glassClearRim: "rgba(255, 255, 255, 0.20)",
    glassClearSheen: "#ffffff",
    glassCard: "rgba(28, 28, 31, 0.78)",
    glassBorder: "rgba(255, 255, 255, 0.13)",
    glassTint: "rgba(24, 24, 27, 0.42)",
    glassTintRed: "rgba(248, 113, 113, 0.14)",
    glassTintAmber: "rgba(255, 255, 255, 0.10)",
    /** Onboarding: the small label over each headline, and the light behind the glass. */
    onboardingKicker: "#e8b455",
    onboardingGlowCool: "#5f7fd0",
    onboardingGlowWarm: "#b98a4e",
  },
} as const;

export type Palette = (typeof palettes)["light"] | (typeof palettes)["dark"];

/** One look for the companion's light, the same in every state: motion and brightness say what it's doing. */
export interface OrbPalette {
  label: string;
  main: string;
  depth: string;
  highlight: string;
}

export const ORB_PALETTES: Readonly<Record<OrbPaletteId, OrbPalette>> = {
  obsidian: { label: "Obsidian", main: "#D7DAE0", depth: "#6B7280", highlight: "#FFFFFF" },
  tungsten: { label: "Tungsten", main: "#FFB454", depth: "#8A4B14", highlight: "#FFE3B0" },
  cassette: { label: "Cassette", main: "#4C6FA8", depth: "#F0803C", highlight: "#F3E6CF" },
  slide: { label: "Slide Film", main: "#D9573F", depth: "#3F7F86", highlight: "#E8B04A" },
  verdigris: { label: "Verdigris", main: "#7FA99B", depth: "#B9774A", highlight: "#E6E0CF" },
  dusk: { label: "Dusk", main: "#8E7CC3", depth: "#D98C9F", highlight: "#F2D5B8" },
};

export function useTheme(): { c: Palette; dark: boolean } {
  const dark = useColorScheme() === "dark";
  return { c: dark ? palettes.dark : palettes.light, dark };
}

export const type = {
  body: 15.5,
  small: 14,
  caption: 12,
  micro: 11,
  title: 17,
  mono: "Menlo",
} as const;

/** A `#rrggbb` palette color at `opacity` (0–1). Safe on the Reanimated UI thread. */
export function alpha(hex: string, opacity: number): string {
  "worklet";
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${opacity})`;
}

/** Strips raw markdown markers so list previews read as crisp plain text. */
export function stripMarkdown(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^[#>\-*+\s]+/gm, "")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cleans markdown heading prefixes from auto-titled manager names (e.g. "# Handoff..."). */
export function cleanManagerName(name: string): string {
  const cleaned = name.replace(/^#+\s*/, "").trim();
  return cleaned || name.trim() || "Manager";
}

/** Human-friendly label for the CLI/model powering a manager or settled session. */
export function agentLabel(agent: MobileAgent | string): string {
  switch (agent) {
    case "claude": return "Claude";
    case "codex": return "Codex";
    case "antigravity": return "Antigravity";
    case "opencode": return "OpenCode";
    case "kimi": return "Kimi";
    case "terminal": return "Terminal";
    default: return "Agent";
  }
}
