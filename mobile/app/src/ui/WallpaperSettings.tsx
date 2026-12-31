import * as Haptics from "expo-haptics";
import { ImagePlus } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, useWindowDimensions, View } from "react-native";
import { squircle } from "./Glass";
import { LookSlider } from "./LookSlider";
import { alpha, useTheme } from "./theme";
import { chooseWallpaper, removeWallpaper, resetWallpaperLook, setWallpaperHidden, setWallpaperLook, useWallpaper } from "./wallpaper";
import { WallpaperLayers } from "./WallpaperLayers";
import { WALLPAPER_LIMITS, type LookField, type Wallpaper } from "./wallpaperModel";
const PREVIEW_WIDTH = 142;

/** Settings → Chat Wallpaper: one picture behind every chat, tuned against a small live chat. */
export function WallpaperSettings() {
  const {
    c
  } = useTheme();
  const saved = useWallpaper();
  /** The slider under the finger. The preview follows it; every chat follows once it's let go. */
  const [draft, setDraft] = useState<Partial<Record<LookField, number>>>({});
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wallpaper: Wallpaper = {
    ...saved,
    ...draft
  };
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
  const slider = (field: LookField, label: string, display: string) => <LookSlider
    label={label}
    value={wallpaper[field]}
    min={WALLPAPER_LIMITS[field].min}
    max={WALLPAPER_LIMITS[field].max}
    display={display}
    onChange={v => setDraft({
      [field]: v
    })}
    onCommit={v => {
      setWallpaperLook(field, v);
      setDraft({});
    }} />;
  return <View style={{
    gap: 18
  }}>

    <View style={{
      alignItems: "center"
    }}>
      <Preview wallpaper={wallpaper} />
    </View>

    <View style={[styles.group, {
      backgroundColor: c.surface
    }]}>

      <View style={styles.nativeRow}>
        <Text style={[styles.nativeLabel, {
          color: c.text,
          flex: 1
        }]}>Show behind chats</Text>
        <Switch
          value={!!saved.uri && !saved.hidden}
          disabled={!saved.uri}
          onValueChange={show => setWallpaperHidden(!show)}
          accessibilityLabel="Show wallpaper behind chats"
          trackColor={{
            false: c.surfaceHover,
            true: c.green
          }}
          thumbColor={c.glassClearSheen} />
      </View>

      <View style={[styles.sep, {
        backgroundColor: c.borderSubtle
      }]} />

      <Pressable
        onPress={() => void choose()}
        disabled={choosing}
        accessibilityRole="button"
        style={styles.nativeRow}>
        <Text style={[styles.nativeLabel, {
          color: c.text,
          flex: 1
        }]}>{saved.uri ? "Change photo" : "Choose photo"}</Text>
        {choosing ? <ActivityIndicator color={c.textSecondary} /> : <ImagePlus size={18} color={c.textSecondary} />}
      </Pressable>
    </View>

    {!!saved.uri && <>
      <View style={[styles.group, {
        backgroundColor: c.surface,
        paddingVertical: 8
      }]}>

        {slider("dim", "Dim", `${wallpaper.dim}%`)}

        {slider("blur", "Blur", wallpaper.blur > 0 ? `${wallpaper.blur} px` : "Off")}

        {slider("fadeStrength", "Bottom fade", wallpaper.fadeStrength > 0 ? `${wallpaper.fadeStrength}%` : "Off")}

        {wallpaper.fadeStrength > 0 && slider("fadeHeight", "Fade height", `${wallpaper.fadeHeight}%`)}
      </View>
      <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>

        <Pressable
          onPress={() => {
            setDraft({});
            resetWallpaperLook();
          }}
          accessibilityRole="button"
          accessibilityLabel="Reset wallpaper look"
          style={styles.nativeRow}>
          <Text style={[styles.nativeLabel, {
            color: c.text
          }]}>Reset look</Text>
        </Pressable>

        <View style={[styles.sep, {
          backgroundColor: c.borderSubtle
        }]} />

        <Pressable
          onPress={() => {
            setError(null);
            setDraft({});
            removeWallpaper();
          }}
          accessibilityRole="button"
          accessibilityLabel="Remove wallpaper photo"
          style={styles.nativeRow}>
          <Text style={[styles.nativeLabel, {
            color: c.red
          }]}>Remove photo</Text>
        </Pressable>
      </View>
    </>}

    {!!error && <Text accessibilityRole="alert" style={[styles.hint, {
      color: c.red
    }]}>{error}</Text>}
  </View>;
}

/** The screen in miniature, at its real shape: what you see here is how a chat will read. */
function Preview({
  wallpaper
}: {
  wallpaper: Wallpaper;
}) {
  const {
    c
  } = useTheme();
  const {
    width,
    height
  } = useWindowDimensions();
  const scale = PREVIEW_WIDTH / width;
  const line = (w: `${number}%`, strong = false) => <View style={{
    width: w,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.text,
    opacity: strong ? 0.92 : 0.62
  }} />;
  return <View
    style={[styles.preview, squircle(24), {
      height: Math.round(height * scale),
      backgroundColor: c.bg,
      borderColor: c.border
    }]}
    accessible
    accessibilityLabel={wallpaper.hidden ? "Preview, wallpaper hidden" : "Preview of a chat with this wallpaper"}>

    {!wallpaper.hidden && <WallpaperLayers wallpaper={wallpaper} scale={scale} />}

    <View style={[styles.mockOrb, {
      backgroundColor: c.glassCard,
      borderColor: c.glassBorder
    }]} />

    <View style={{
      flex: 1
    }} />

    <View style={[styles.mockBubble, {
      backgroundColor: c.userBubble,
      borderColor: c.userBubbleBorder
    }]}>

      <View style={{
        width: 46,
        height: 4,
        borderRadius: 2,
        backgroundColor: c.userBubbleText,
        opacity: 0.9
      }} />
    </View>

    <View style={[styles.mockReply, !wallpaper.hidden && {
      backgroundColor: alpha(c.bg, 0.64),
      borderColor: c.borderSubtle,
      borderWidth: StyleSheet.hairlineWidth
    }]}>

      {line("58%", true)}

      {line("100%")}

      {line("92%")}

      {line("70%")}
    </View>

    <View style={[styles.mockComposer, {
      backgroundColor: c.glassCard,
      borderColor: c.glassBorder
    }]}>

      <View style={{
        width: 40,
        height: 4,
        borderRadius: 2,
        backgroundColor: c.textMuted
      }} />

      <View style={[styles.mockSend, {
        backgroundColor: c.accent
      }]} />
    </View>
  </View>;
}
const styles = StyleSheet.create({
  group: {
    paddingHorizontal: 16,
    borderRadius: 26,
    borderCurve: "continuous",
    overflow: "hidden"
  },
  nativeRow: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  nativeLabel: {
    fontSize: 17
  },
  hint: {
    fontSize: 12.5,
    lineHeight: 17
  },
  sep: {
    height: StyleSheet.hairlineWidth
  },
  preview: {
    width: PREVIEW_WIDTH,
    padding: 9,
    gap: 9,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden"
  },
  mockOrb: {
    alignSelf: "center",
    marginTop: 8,
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth
  },
  mockBubble: {
    alignSelf: "flex-end",
    paddingHorizontal: 9,
    paddingVertical: 8,
    borderRadius: 10,
    borderBottomRightRadius: 4,
    borderWidth: StyleSheet.hairlineWidth
  },
  mockReply: {
    gap: 6,
    borderRadius: 9,
    borderCurve: "continuous",
    paddingHorizontal: 7,
    paddingVertical: 8
  },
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
    borderWidth: StyleSheet.hairlineWidth
  },
  mockSend: {
    width: 15,
    height: 15,
    borderRadius: 7.5
  }
});
