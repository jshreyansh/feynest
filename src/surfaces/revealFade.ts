import type { SurfaceLifecycleState } from "../../shared/surface-lease";

/** Fade-out settle duration (ms) matching `--duration-instant` (80 ms). */
export const SURFACE_REVEAL_FADE_MS = 90;

/**
 * Pure transition helper for `useSurfaceRevealFade`:
 * - Keeps `SurfacePaperOverlay` mounted continuously with `fading = true` on
 *   the exact render frame when a surface reveals (`paper|waking|frozen ->
 *   live|pinned`), eliminating unmount/remount flash.
 * - Clears `fading` immediately on `live <-> pinned` transitions so pinning or
 *   unpinning within 90ms never leaves `fading` stuck `true`.
 */
export function resolveRevealFadeFrame(
  livingPaper: boolean,
  prevState: SurfaceLifecycleState,
  state: SurfaceLifecycleState,
  fadingState: boolean,
): { showOverlay: boolean; fading: boolean; revealed: boolean } {
  if (!livingPaper) {
    return { showOverlay: false, fading: false, revealed: false };
  }
  const wasOverlay = prevState === "paper" || prevState === "waking" || prevState === "frozen";
  const isOverlay = state === "paper" || state === "waking" || state === "frozen";
  const revealed = wasOverlay && !isOverlay;
  if (isOverlay) {
    return { showOverlay: true, fading: false, revealed: false };
  }
  const fading = revealed || (fadingState && prevState === state);
  return { showOverlay: fading, fading, revealed };
}
