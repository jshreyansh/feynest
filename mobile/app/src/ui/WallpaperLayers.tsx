import { Image } from "expo-image";
import { memo, useId, useMemo } from "react";
import { StyleSheet, useWindowDimensions, View, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { alpha, useTheme } from "./theme";
import { useOnWallpaper, useWallpaper } from "./wallpaper";
import { fadeStops, imageBlurRadius, type Wallpaper } from "./wallpaperModel";

/** The wallpaper, its dim and its bottom fade, filling the box they're in, behind everything after them. */
export const WallpaperLayers = memo(function WallpaperLayers({
  wallpaper,
  scale = 1,
}: {
  wallpaper: Wallpaper;
  /** For a small preview: its width over the screen's. */
  scale?: number;
}) {
  const { c } = useTheme();
  const { width, height } = useWindowDimensions();
  const gradId = `wallpaper-fade-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const { uri, dim, blur, fadeStrength, fadeHeight } = wallpaper;
  // The same object while the picture is the same: a slider move never sends it to the native view again.
  const source = useMemo(() => (uri ? { uri } : null), [uri]);
  if (!source) return null;
  // Reaches past the edges when blurred, so they stay as full as the middle.
  const bleed = blur > 0 ? -Math.ceil(blur * 2 * scale) : 0;
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.clip]} accessibilityElementsHidden>
      <Image
        source={source}
        contentFit="cover"
        blurRadius={imageBlurRadius(wallpaper, width, height)}
        cachePolicy="memory"
        transition={0}
        style={{ position: "absolute", top: bleed, right: bleed, bottom: bleed, left: bleed }}
      />
      {dim > 0 && <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg, opacity: dim / 100 }]} />}
      {fadeStrength > 0 && (
        // Always the full box, and the stops move: an SVG that changes size keeps its old drawing.
        <View style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%" preserveAspectRatio="none">
            <Defs>
              <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                {fadeStops(fadeStrength, fadeHeight).map((s) => (
                  <Stop key={s.offset} offset={s.offset} stopColor={c.bg} stopOpacity={s.opacity} />
                ))}
              </LinearGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${gradId})`} />
          </Svg>
        </View>
      )}
    </View>
  );
});

/** The saved wallpaper behind a chat, or nothing. */
export function ChatWallpaper() {
  const wallpaper = useWallpaper();
  return wallpaper.uri && !wallpaper.hidden ? <WallpaperLayers wallpaper={wallpaper} /> : null;
}

/** On a wallpaper, small gray text that sits straight on the chat gets a soft pill behind it. Off one, nothing. */
export function useTextBacking(): ViewStyle | null {
  const { c } = useTheme();
  return useOnWallpaper()
    ? {
        backgroundColor: alpha(c.bg, 0.58),
        borderRadius: 12,
        borderCurve: "continuous",
        paddingTop: 4,
        paddingBottom: 4,
        paddingLeft: 9,
        paddingRight: 9,
      }
    : null;
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
});
