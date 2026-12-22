import { useCallback, useEffect, useRef, useState } from "react";
import type { LayoutChangeEvent } from "react-native";
import {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

/** "No limit": what an open fold clips at, so text that keeps streaming is never cut. */
const OPEN = 100_000;
/** Apple's ease-out for things that grow toward you: quick start, long gentle landing. */
const FOLD_TIMING = { duration: 420, easing: Easing.bezier(0.22, 1, 0.36, 1) };

/**
 * A box that folds its content down to `collapsedHeight` and opens it again, animating
 * its clip (`maxHeight`) on the UI thread instead of snapping between two layouts.
 *
 * - The content inside is laid out at its natural height either way, so one `onLayout`
 *   on it tells the real height without a second hidden render.
 * - `folded` can be right on the very first frame (from an estimate), so a long reply
 *   never flashes at full height and then snaps shut.
 * - A change that only comes from that first measurement applies at once: it happens
 *   off screen while the list renders ahead, and animating it would be wasted motion.
 */
export function useFold({ folded, collapsedHeight }: { folded: boolean; collapsedHeight: number }) {
  const reduceMotion = useReducedMotion();
  const [measured, setMeasured] = useState(0);
  const measuredRef = useRef(0);
  const firstMeasure = useRef(false);
  const clip = useSharedValue(folded ? collapsedHeight : OPEN);

  const onContentLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.ceil(e.nativeEvent.layout.height);
    if (Math.abs(h - measuredRef.current) < 1) return;
    if (!measuredRef.current) firstMeasure.current = true;
    measuredRef.current = h;
    setMeasured(h);
  }, []);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    const full = measuredRef.current;
    const instant = firstMeasure.current || !full || reduceMotion;
    firstMeasure.current = false;
    if (instant) {
      clip.value = folded ? collapsedHeight : OPEN;
      return;
    }
    // Start from what's on screen now: an open fold sits at OPEN, which is really `full`.
    clip.value = Math.min(clip.value, full);
    clip.value = withTiming(folded ? collapsedHeight : full, FOLD_TIMING, (done) => {
      "worklet";
      if (done && !folded) clip.value = OPEN;
    });
    // Only a change of `folded` moves the clip; the measured height is read when it does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folded, collapsedHeight]);

  // After the render that took the first measurement, later changes animate.
  useEffect(() => {
    firstMeasure.current = false;
  }, [measured]);

  const clipStyle = useAnimatedStyle(() => ({ maxHeight: clip.value }));
  /** 1 while folded, easing to 0 as it opens: for the fade over the cut. */
  const fadeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(clip.value, [collapsedHeight, collapsedHeight + 72], [1, 0], Extrapolation.CLAMP),
  }));

  return { measured, onContentLayout, clipStyle, fadeStyle };
}
