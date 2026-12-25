import * as Haptics from "expo-haptics";
import { useCallback, useRef, useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import Animated, { runOnJS, useAnimatedReaction, useAnimatedRef, useAnimatedScrollHandler, useSharedValue } from "react-native-reanimated";
import { clampStop } from "./story";

/**
 * The onboarding's pager: a native paging UIScrollView, read on the UI thread.
 * `position` is where it is in stops (0 .. `last`, a little past either end
 * while it rubber-bands); everything that moves with the finger reads it.
 */
export function useStoryPager({ initialPage, last, width, reduceMotion }: { initialPage: number; last: number; width: number; reduceMotion: boolean }) {
  const first = clampStop(initialPage, last);
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const position = useSharedValue(first);
  const [nearest, setNearest] = useState(first);
  /** The stop it's resting on or heading to. */
  const target = useRef(first);
  const [contentOffset] = useState(() => ({ x: first * width, y: 0 }));

  const onScroll = useAnimatedScrollHandler(
    {
      onScroll: (e) => {
        position.value = e.contentOffset.x / Math.max(1, width);
      },
    },
    [width],
  );

  useAnimatedReaction(
    () => Math.max(0, Math.min(last, Math.round(position.value))),
    (now, before) => {
      if (now !== before) runOnJS(setNearest)(now);
    },
    [last],
  );

  /** The pages were laid out, or got a new width. A scroll before then lands on nothing, so go to the stop now. */
  const onContentSizeChange = useCallback(() => {
    scrollRef.current?.scrollTo({ x: target.current * width, animated: false });
  }, [scrollRef, width]);

  const goTo = useCallback(
    (index: number, { instant = false }: { instant?: boolean } = {}) => {
      const next = clampStop(index, last);
      if (next !== target.current && !instant) void Haptics.selectionAsync();
      target.current = next;
      const still = instant || reduceMotion;
      if (still) position.value = next;
      scrollRef.current?.scrollTo({ x: next * width, animated: !still });
    },
    [last, position, reduceMotion, scrollRef, width],
  );

  /** A swipe came to rest. `goTo` has already ticked for its own stop. */
  const onMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const settled = clampStop(e.nativeEvent.contentOffset.x / Math.max(1, width), last);
      if (settled === target.current) return;
      target.current = settled;
      void Haptics.selectionAsync();
    },
    [last, width],
  );

  return { scrollRef, position, nearest, contentOffset, onScroll, onMomentumScrollEnd, onContentSizeChange, goTo };
}
