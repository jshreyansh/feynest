/**
 * How the picture behind every chat is shown: the phone's version of the
 * desktop's src/canvas/wallpaper.ts. Back to front: the image (blurred), a dim
 * over all of it, and a fade rising from the bottom where the composer sits.
 * The dim and the fade go toward the theme's background, so the light theme
 * washes a picture out rather than muddying it.
 */
export interface WallpaperLook {
  /** 0–90: how much of the theme's background lies over the whole picture. */
  dim: number;
  /** 0–24 points on a full screen. */
  blur: number;
  /** 0–100: how strong the fade is at the bottom edge. 0 is none. */
  fadeStrength: number;
  /** 10–100: how far up the fade reaches, as a share of the screen's height. */
  fadeHeight: number;
}

export interface Wallpaper extends WallpaperLook {
  uri: string | null;
  /** Kept but not shown. */
  hidden: boolean;
  /** The saved image's own size, to turn a blur in points into one in its pixels. */
  width: number;
  height: number;
}

export type LookField = keyof WallpaperLook;

export const WALLPAPER_LIMITS: Record<LookField, { min: number; max: number }> = {
  dim: { min: 0, max: 90 },
  blur: { min: 0, max: 24 },
  fadeStrength: { min: 0, max: 100 },
  fadeHeight: { min: 10, max: 100 },
};

export const DEFAULT_LOOK: WallpaperLook = { dim: 35, blur: 0, fadeStrength: 60, fadeHeight: 38 };

export const NO_WALLPAPER: Wallpaper = { ...DEFAULT_LOOK, uri: null, hidden: false, width: 0, height: 0 };

export function clampLook(field: LookField, value: unknown): number {
  const { min, max } = WALLPAPER_LIMITS[field];
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LOOK[field];
  return Math.round(Math.max(min, Math.min(max, value)));
}

/** What was saved, each field checked; what's missing or wrong is the default. */
export function parseWallpaper(image: unknown, look: unknown): Wallpaper {
  let raw: Record<string, unknown> = {};
  if (typeof look === "string") {
    try {
      const value: unknown = JSON.parse(look);
      if (value && typeof value === "object") raw = value as Record<string, unknown>;
    } catch {
      // Unreadable: the defaults.
    }
  }
  const size = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  return {
    uri: typeof image === "string" && image.startsWith("data:image/") ? image : null,
    hidden: raw.hidden === true,
    dim: clampLook("dim", raw.dim),
    blur: clampLook("blur", raw.blur),
    fadeStrength: clampLook("fadeStrength", raw.fadeStrength),
    fadeHeight: clampLook("fadeHeight", raw.fadeHeight),
    width: size(raw.width),
    height: size(raw.height),
  };
}

export const isDefaultLook = (w: WallpaperLook): boolean =>
  (Object.keys(DEFAULT_LOOK) as LookField[]).every((k) => w[k] === DEFAULT_LOOK[k]);

/**
 * expo-image's `blurRadius` for a blur of `blur` points on a full screen.
 * It halves the number and blurs the image's own pixels before fitting it, so
 * the same value also looks right in a small preview.
 */
export function imageBlurRadius(w: Wallpaper, screenWidth: number, screenHeight: number): number {
  if (w.blur <= 0) return 0;
  if (!w.width || !w.height) return w.blur * 2;
  const pointsPerPixel = Math.max(screenWidth / w.width, screenHeight / w.height);
  return Math.round((w.blur * 2) / pointsPerPixel);
}

/**
 * The bottom fade from its top edge (offset 0) to the bottom (1), as opacity
 * toward the background. Same curve as the desktop: it holds most of its
 * strength through the lower half, then eases out with no line at the top.
 */
export function fadeStops(strength: number, height: number): Array<{ offset: number; opacity: number }> {
  const s = strength / 100;
  const h = height / 100;
  const at = (p: number) => 1 - h + p * h;
  return [
    { offset: at(0), opacity: 0 },
    { offset: at(0.08), opacity: 0.12 * s },
    { offset: at(0.25), opacity: 0.4 * s },
    { offset: at(0.55), opacity: 0.8 * s },
    { offset: 1, opacity: s },
  ];
}
