import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable, type GlassStyle } from "expo-glass-effect";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { palettes, useTheme } from "./theme";

const LIQUID_GLASS = Platform.OS === "ios" && isLiquidGlassAvailable();

/**
 * Apple UIKit continuous superellipse squircle geometry (`CALayerCornerCurve.continuous`).
 * Use everywhere instead of plain circular `borderRadius`, except for true circles.
 */
export function squircle(radius: number): Pick<ViewStyle, "borderRadius" | "borderCurve"> {
  return { borderRadius: radius, borderCurve: "continuous" };
}

/** A perfect circle of this diameter: a continuous curve at half the size pinches the sides. */
export function circle(size: number): Pick<ViewStyle, "width" | "height" | "borderRadius" | "borderCurve"> {
  return { width: size, height: size, borderRadius: size / 2, borderCurve: "circular" };
}

/**
 * Native Apple iOS 26 Liquid Glass surface via `expo-glass-effect`, with a native
 * `BlurView` fallback on older iOS versions.
 *
 * - `effect="regular"`: frosted, for cards and sheets that carry reading text.
 * - `effect="clear"`: the refracting glass Apple uses for floating controls. Before
 *   iOS 26 it falls back to an ultra-thin blur, a faint tint, a bright rim and a soft
 *   top sheen, never the opaque frosted cover.
 * - `shape="circle"` makes a true circle (`radius` is then half the width).
 * - `scheme="dark"` keeps it dark on a surface that's always dark (the voice stage).
 */
export function GlassSurface({
  children,
  style,
  radius = 20,
  effect = "regular",
  shape = "squircle",
  interactive = false,
  tintColor,
  scheme,
}: {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  effect?: GlassStyle;
  shape?: "squircle" | "circle";
  interactive?: boolean;
  tintColor?: string;
  scheme?: "dark";
}) {
  const theme = useTheme();
  const dark = scheme === "dark" || theme.dark;
  const c = scheme === "dark" ? palettes.dark : theme.c;
  const corners: ViewStyle =
    shape === "circle" ? { borderRadius: radius, borderCurve: "circular" } : squircle(radius);
  const clear = effect === "clear";

  if (LIQUID_GLASS) {
    return (
      <GlassView
        glassEffectStyle={effect}
        isInteractive={interactive}
        colorScheme={dark ? "dark" : "light"}
        tintColor={tintColor}
        style={[styles.glass, corners, style]}
      >
        {children}
      </GlassView>
    );
  }

  if (clear) {
    return (
      <View style={[styles.fallbackWrap, corners, { borderColor: c.glassClearRim }, style]}>
        <BlurView
          intensity={dark ? 38 : 44}
          tint={dark ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"}
          style={StyleSheet.absoluteFill}
        />
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tintColor ?? c.glassClearFallback }]} />
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id="glass-clear-sheen" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={c.glassClearSheen} stopOpacity={dark ? 0.16 : 0.42} />
                <Stop offset="46%" stopColor={c.glassClearSheen} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#glass-clear-sheen)" />
          </Svg>
        </View>
        {children}
      </View>
    );
  }

  return (
    <View style={[styles.fallbackWrap, corners, { borderColor: c.glassBorder }, style]}>
      <BlurView intensity={dark ? 54 : 72} tint={dark ? "dark" : "light"} style={StyleSheet.absoluteFill} />
      <View
        pointerEvents="none"
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: tintColor ?? c.glassFallback },
        ]}
      />
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  glass: {
    overflow: "hidden",
  },
  fallbackWrap: {
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
