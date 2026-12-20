/** Small, bounded preview transported across preload; never the source file. */
export type ThumbnailResult = { ok: true; dataUrl: string } | { ok: false; error: string };
