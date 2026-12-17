/**
 * Canvas backdrop for embedded `<webview>` browser pages.
 *
 * In a normal browser tab, Blink paints an opaque canvas backdrop behind pages
 * whose `<html>` and `<body>` backgrounds are transparent: white (`#ffffff`)
 * for standard/light pages, and Chromium's dark `Canvas` (`#121212`) for pages
 * whose used color scheme is dark.
 *
 * Electron's `<webview>` embeds a GuestView whose child-frame surface is
 * transparent (`rgba(0, 0, 0, 0)`), so without an explicit opaque backdrop on
 * the `<webview>` element, Feynest's own `--surface` bleeds through: dark-mode
 * Feynest puts charcoal behind light-only pages (like App Store Connect), and
 * light-mode Feynest puts cream behind dark `color-scheme` pages.
 *
 * Setting the backdrop on the `<webview>` host element (and snapshot `<img>`
 * elements) rather than inside the guest DOM preserves CSS background
 * propagation from `<body>` to the viewport canvas and never mutates the page.
 */

export type BrowserCanvasScheme = "light" | "dark";

export const BROWSER_CANVAS_LIGHT = "#ffffff";
export const BROWSER_CANVAS_DARK = "#121212";

/** Host-bound IPC channel emitted by `electron/browser-observer-preload.ts`. */
export const BROWSER_PAGE_CANVAS_CHANNEL = "feynest:page-canvas";

export interface PageColorSchemeInput {
  /** `getComputedStyle(document.documentElement).colorScheme` */
  rootColorScheme?: string | null;
  /** First valid `<meta name="color-scheme" content="...">` value, if any. */
  metaColorScheme?: string | null;
  /** `window.matchMedia("(prefers-color-scheme: dark)").matches` */
  prefersDark: boolean;
}

/**
 * Parses a CSS `color-scheme` or `<meta name="color-scheme">` value into the
 * document's used color scheme per CSS Color Adjustment Level 1 §2.1, or `null`
 * if the value does not specify a valid scheme (`normal`, empty, or unknown).
 */
export function parseColorSchemeValue(
  raw: string | null | undefined,
  prefersDark: boolean,
): BrowserCanvasScheme | null {
  if (!raw) return null;
  const tokens = raw.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (tokens.includes("normal")) return null;
  const hasLight = tokens.includes("light");
  const hasDark = tokens.includes("dark");
  if (hasDark && !hasLight) return "dark";
  if (hasLight && !hasDark) return "light";
  if (hasLight && hasDark) return prefersDark ? "dark" : "light";
  return null;
}

/**
 * Resolves a document's used canvas color scheme (`light` or `dark`).
 *
 * CSS `:root { color-scheme }` takes precedence over `<meta name="color-scheme">`;
 * pages that declare neither always default to `light`, matching Chrome/Safari.
 */
export function resolvePageColorScheme(input: PageColorSchemeInput): BrowserCanvasScheme {
  const fromCss = parseColorSchemeValue(input.rootColorScheme, input.prefersDark);
  if (fromCss) return fromCss;
  const fromMeta = parseColorSchemeValue(input.metaColorScheme, input.prefersDark);
  if (fromMeta) return fromMeta;
  return "light";
}

export function browserCanvasColor(scheme: BrowserCanvasScheme | undefined): string {
  return scheme === "dark" ? BROWSER_CANVAS_DARK : BROWSER_CANVAS_LIGHT;
}

export function isBrowserCanvasScheme(value: unknown): value is BrowserCanvasScheme {
  return value === "light" || value === "dark";
}
