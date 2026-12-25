import { useState, type ReactNode } from "react";
import { StyleSheet, View, type LayoutChangeEvent } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, type SharedValue } from "react-native-reanimated";

/** The space either side of a showcase: the words and the main button start on the same line. */
const GUTTER = 24;
const MAX_WIDTH = 400;

/** What every showcase gets from its page. */
export interface ShowcaseProps {
  /** Its stop is the one on screen: loops run only then. */
  active: boolean;
  index: number;
  position: SharedValue<number>;
  /** The height it has. A drawing taller than this is scaled to fit. */
  room: number;
}

/**
 * Centres a showcase in the room above the copy and, on a short iPhone, scales
 * it down until all of it shows. Nothing in a hero can be cut off or reach the words.
 */
export function Fit({ children }: { children: (room: number) => ReactNode }) {
  const [room, setRoom] = useState(0);
  const [tall, setTall] = useState(0);
  const read = (set: (n: number) => void) => (e: LayoutChangeEvent) => set(Math.round(e.nativeEvent.layout.height));
  const scale = room > 0 && tall > room ? room / tall : 1;
  return (
    <View style={styles.room} onLayout={read(setRoom)}>
      {room > 0 && (
        <View style={[styles.content, { transform: [{ scale }] }]} onLayout={read(setTall)}>
          {children(room)}
        </View>
      )}
    </View>
  );
}

/** Moves a layer a little more than its page while the page slides, for depth. At rest it's in place. */
export function Drift({ index, position, by, children }: { index: number; position: SharedValue<number>; by: number; children: ReactNode }) {
  const still = useReducedMotion();
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: still ? 0 : (index - position.value) * by }] }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  room: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: GUTTER },
  content: { width: "100%", maxWidth: MAX_WIDTH, flexShrink: 0 },
});
