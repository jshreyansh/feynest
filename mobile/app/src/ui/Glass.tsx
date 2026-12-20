import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable, type GlassStyle } from "expo-glass-effect";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useTheme } from "./theme";

const LIQUID_GLASS = Platform.OS === "ios" && isLiquidGlassAvailable();

/**
 * Apple UIKit continuous superellipse squircle geometry (`CALayerCornerCurve.continuous`).
 * Use everywhere instead of plain circular `borderRadius`.
 */
export function squircle(radius: number): Pick<ViewStyle, "borderRadius" | "borderCurve"> {
  return { borderRadius: radius, borderCurve: "continuous" };
}

/**
 * Native Apple iOS 26 Liquid Glass surface via `expo-glass-effect`, with a
 * frosted native `BlurView` fallback on older iOS versions — always clipped
 * with Apple continuous squircle corners.
 */
export function GlassSurface({
  children,
  style,
  radius = 20,
  effect = "regular",
  interactive = false,
  tintColor,
}: {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  effect?: GlassStyle;
  interactive?: boolean;
  tintColor?: string;
}) {
  const { c, dark } = useTheme();
  const baseRadius = squircle(radius);

  if (LIQUID_GLASS) {
    return (
      <GlassView
        glassEffectStyle={effect}
        isInteractive={interactive}
        colorScheme={dark ? "dark" : "light"}
        tintColor={tintColor}
        style={[styles.glass, baseRadius, style]}
      >
        {children}
      </GlassView>
    );
  }

  return (
    <View style={[styles.fallbackWrap, baseRadius, { borderColor: c.glassBorder }, style]}>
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
