import * as Haptics from "expo-haptics";
import { Eye, EyeOff, ImagePlus, Images, Trash2 } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { GlassSurface, squircle } from "./Glass";
import { LookSlider } from "./LookSlider";
import { alpha, type, useTheme } from "./theme";
import {
  chooseWallpaper,
  removeWallpaper,
  resetWallpaperLook,
  setWallpaperHidden,
  setWallpaperLook,
  useWallpaper,
} from "./wallpaper";
import { WallpaperLayers } from "./WallpaperLayers";
import { isDefaultLook, WALLPAPER_LIMITS, type LookField, type Wallpaper } from "./wallpaperModel";

const PREVIEW_WIDTH = 142;

/** Settings → Chat Wallpaper: one picture behind every chat, tuned against a small live chat. */
export function WallpaperSettings() {
  const { c } = useTheme();
  const saved = useWallpaper();
  /** The slider under the finger. The preview follows it; every chat follows once it's let go. */
  const [draft, setDraft] = useState<Partial<Record<LookField, number>>>({});
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wallpaper: Wallpaper = { ...saved, ...draft };

  const choose = async () => {
    if (choosing) return;
    void Haptics.selectionAsync();
    setChoosing(true);
    setError(null);
    try {
      if (await chooseWallpaper()) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      console.warn("Couldn't set the wallpaper", e);
      setError("Couldn't use that photo. Try another one.");
    } finally {
      setChoosing(false);
    }
  };

  const slider = (field: LookField, label: string, display: string) => (
    <LookSlider
      label={label}
      value={wallpaper[field]}
      min={WALLPAPER_LIMITS[field].min}
      max={WALLPAPER_LIMITS[field].max}
      display={display}
      onChange={(v) => setDraft({ [field]: v })}
      onCommit={(v) => {
        setWallpaperLook(field, v);
        setDraft({});
      }}
    />
  );

  return (
    <View style={{ gap: 6 }}>
      <Text style={[styles.section, { color: c.textMuted }]}>Chat Wallpaper</Text>
      <GlassSurface radius={20} style={styles.group}>
        {!saved.uri ? (
          <View style={styles.empty}>
            <View style={[styles.emptyIcon, squircle(14), { backgroundColor: c.accentSoft }]}>
              <Images size={21} color={c.textSecondary} strokeWidth={1.8} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.emptyTitle, { color: c.text }]}>No wallpaper yet</Text>
              <Text style={[styles.hint, { color: c.textMuted }]}>Shows behind every chat</Text>
            </View>
            <Pressable
              onPress={() => void choose()}
              disabled={choosing}
              accessibilityRole="button"
              accessibilityLabel="Choose photo"
              style={({ pressed }) => [styles.choose, squircle(13), { backgroundColor: c.accent, opacity: pressed ? 0.82 : 1 }]}
            >
              {choosing ? (
                <ActivityIndicator size="small" color={c.accentForeground} />
              ) : (
                <Text style={[styles.chooseText, { color: c.accentForeground }]}>Choose photo</Text>
              )}
            </Pressable>
          </View>
        ) : (
          <>
            <View style={styles.top}>
              <Preview wallpaper={wallpaper} />
              <View style={styles.actions}>
                <Action
                  label="Change"
                  icon={choosing ? <ActivityIndicator size="small" color={c.textSecondary} /> : <ImagePlus size={17} color={c.text} strokeWidth={1.9} />}
                  onPress={() => void choose()}
                />
                <Action
                  label={saved.hidden ? "Show" : "Hide"}
                  icon={saved.hidden ? <Eye size={17} color={c.text} strokeWidth={1.9} /> : <EyeOff size={17} color={c.text} strokeWidth={1.9} />}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setWallpaperHidden(!saved.hidden);
                  }}
                />
                <Action
                  label="Remove"
                  icon={<Trash2 size={17} color={c.text} strokeWidth={1.9} />}
                  onPress={() => {
                    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                    setError(null);
                    removeWallpaper();
                  }}
                />
                <View style={{ flex: 1 }} />
                <Text style={[styles.hint, { color: error ? c.red : c.textMuted }]}>
                  {error ?? (saved.hidden ? "Hidden. Your photo and settings are kept." : "Shown behind every chat on this iPhone.")}
                </Text>
                {!isDefaultLook(wallpaper) && (
                  <Animated.View entering={FadeIn.duration(150)} style={{ alignSelf: "flex-start" }}>
                    <Pressable
                      onPress={() => {
                        void Haptics.selectionAsync();
                        setDraft({});
                        resetWallpaperLook();
                      }}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel="Reset wallpaper look"
                      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
                    >
                      <Text style={[styles.reset, { color: c.text }]}>Reset look</Text>
                    </Pressable>
                  </Animated.View>
                )}
              </View>
            </View>
            <View style={[styles.sep, { backgroundColor: c.borderSubtle }]} />
            <View style={styles.sliders}>
              {slider("dim", "Dim", `${wallpaper.dim}%`)}
              {slider("blur", "Blur", wallpaper.blur > 0 ? `${wallpaper.blur}px` : "Off")}
              {slider("fadeStrength", "Bottom fade", wallpaper.fadeStrength > 0 ? `${wallpaper.fadeStrength}%` : "Off")}
              {wallpaper.fadeStrength > 0 && slider("fadeHeight", "Fade height", `${wallpaper.fadeHeight}%`)}
            </View>
          </>
        )}
        {!saved.uri && !!error && <Text style={[styles.hint, { color: c.red }]}>{error}</Text>}
      </GlassSurface>
    </View>
  );
}

function Action({ label, icon, onPress }: { label: string; icon: ReactNode; onPress: () => void }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${label} wallpaper`}
      style={({ pressed }) => [styles.action, squircle(13), { backgroundColor: c.accentSoft, opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={styles.actionIcon}>{icon}</View>
      <Text style={[styles.actionText, { color: c.text }]}>{label}</Text>
    </Pressable>
  );
}

/** The screen in miniature, at its real shape: what you see here is how a chat will read. */
function Preview({ wallpaper }: { wallpaper: Wallpaper }) {
  const { c } = useTheme();
  const { width, height } = useWindowDimensions();
  const scale = PREVIEW_WIDTH / width;
  const line = (w: `${number}%`, strong = false) => (
    <View style={{ width: w, height: 4, borderRadius: 2, backgroundColor: c.text, opacity: strong ? 0.92 : 0.62 }} />
  );
  return (
    <View
      style={[
        styles.preview,
        squircle(24),
        { height: Math.round(height * scale), backgroundColor: c.bg, borderColor: c.border },
      ]}
      accessible
      accessibilityLabel={wallpaper.hidden ? "Preview, wallpaper hidden" : "Preview of a chat with this wallpaper"}
    >
      {!wallpaper.hidden && <WallpaperLayers wallpaper={wallpaper} scale={scale} />}
      <View style={[styles.mockOrb, { backgroundColor: c.glassCard, borderColor: c.glassBorder }]} />
      <View style={{ flex: 1 }} />
      <View style={[styles.mockBubble, { backgroundColor: c.userBubble, borderColor: c.userBubbleBorder }]}>
        <View style={{ width: 46, height: 4, borderRadius: 2, backgroundColor: c.userBubbleText, opacity: 0.9 }} />
      </View>
      <View
        style={[
          styles.mockReply,
          !wallpaper.hidden && { backgroundColor: alpha(c.bg, 0.64), borderColor: c.borderSubtle, borderWidth: StyleSheet.hairlineWidth },
        ]}
      >
        {line("58%", true)}
        {line("100%")}
        {line("92%")}
        {line("70%")}
      </View>
      <View style={[styles.mockComposer, { backgroundColor: c.glassCard, borderColor: c.glassBorder }]}>
        <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: c.textMuted }} />
        <View style={[styles.mockSend, { backgroundColor: c.accent }]} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: type.micro, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.7, paddingHorizontal: 4 },
  group: { padding: 14, gap: 14 },
  empty: { flexDirection: "row", alignItems: "center", gap: 12 },
  emptyIcon: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  emptyTitle: { fontSize: 14.5, fontWeight: "600", letterSpacing: -0.2 },
  hint: { fontSize: 12.5, lineHeight: 17 },
  choose: { minWidth: 108, height: 38, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  chooseText: { fontSize: 13.5, fontWeight: "600" },
  top: { flexDirection: "row", gap: 14 },
  actions: { flex: 1, gap: 8 },
  action: { flexDirection: "row", alignItems: "center", gap: 10, height: 44, paddingHorizontal: 13 },
  actionIcon: { width: 20, alignItems: "center" },
  actionText: { fontSize: 14.5, fontWeight: "500", letterSpacing: -0.15 },
  reset: { fontSize: 13.5, fontWeight: "600", paddingVertical: 2 },
  sep: { height: StyleSheet.hairlineWidth },
  sliders: { gap: 8 },
  preview: { width: PREVIEW_WIDTH, padding: 9, gap: 9, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  mockOrb: { alignSelf: "center", marginTop: 8, width: 20, height: 20, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  mockBubble: {
    alignSelf: "flex-end",
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: 10,
    borderBottomRightRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mockReply: { gap: 6, borderRadius: 9, borderCurve: "continuous", paddingHorizontal: 7, paddingVertical: 8 },
  mockComposer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 22,
    marginTop: 3,
    marginBottom: 4,
    paddingLeft: 10,
    paddingRight: 3.5,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mockSend: { width: 15, height: 15, borderRadius: 7.5 },
});
