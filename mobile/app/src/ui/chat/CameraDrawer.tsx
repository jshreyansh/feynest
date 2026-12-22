import { CameraView, useCameraPermissions, type CameraType, type FlashMode } from "expo-camera";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { Image as ImageIcon, MoreHorizontal, SwitchCamera, X, Zap, ZapOff } from "lucide-react-native";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  FadeOut,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { GlassSurface, squircle } from "../Glass";
import { alpha, palettes } from "../theme";

/** The camera is always a dark surface, so it uses the dark palette in both themes. */
const ink = palettes.dark;
const SPRING = { damping: 24, stiffness: 260, mass: 0.8 };
const CONTROL = 44;
const GRAB_ZONE = 56;
/**
 * expo-camera's `zoom` runs 0–1, and iOS maps it exponentially from the lens's minimum
 * to the format's maximum factor (16× on recent iPhones' wide camera photo formats), so
 * ln 2 / ln 16 = 0.25 is 2×. On a phone whose maximum differs it is close to, not exactly, 2×.
 */
const ZOOM_2X = 0.25;

export type ShotResult = "added" | "full" | "too-big" | "failed";

export interface CameraShot {
  uri: string;
  width: number;
  height: number;
}

type Size = "half" | "full";

/**
 * Live camera in a drawer under the composer, Claude Duet style: it opens at half
 * height so the chat, the attached photos and the composer stay in view above it, and
 * the grabber drags (or taps) it to full height or down to close. The `CameraView` is
 * only mounted while the drawer is open, so iOS's green camera dot goes out as soon
 * as it closes.
 */
export function CameraDrawer({
  open,
  halfHeight,
  fullHeight,
  bottom,
  maxPhotos,
  room,
  onShot,
  onOpenLibrary,
  onRequestClose,
  onGone,
}: {
  /** Whether it should be up; closing animates out, then `onGone`. */
  open: boolean;
  halfHeight: number;
  fullHeight: number;
  /** Gap between the drawer and the bottom of the screen. */
  bottom: number;
  maxPhotos: number;
  /** Photos the message can still take. */
  room: () => number;
  onShot: (shot: CameraShot) => Promise<ShotResult>;
  onOpenLibrary: () => void;
  onRequestClose: () => void;
  onGone: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef<ComponentRef<typeof CameraView> | null>(null);
  const [size, setSize] = useState<Size>("half");
  const [ready, setReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [facing, setFacing] = useState<CameraType>("back");
  const [flash, setFlash] = useState<FlashMode>("auto");
  const [zoomed, setZoomed] = useState(false);
  const [shots, setShots] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const h = useSharedValue(0);
  const start = useSharedValue(0);
  const shutter = useSharedValue(1);
  const flashOverlay = useSharedValue(0);

  const granted = permission?.granted === true;
  const live = open && granted;

  // Ask once, the first time; after a refusal show the calm Settings card instead.
  useEffect(() => {
    if (open && permission && !permission.granted && permission.status === "undetermined" && permission.canAskAgain) {
      void requestPermission();
    }
  }, [open, permission, requestPermission]);

  const onGoneRef = useRef(onGone);
  useEffect(() => {
    onGoneRef.current = onGone;
  }, [onGone]);
  const gone = () => onGoneRef.current();

  // Up at half when opened; down and gone when closed. A reopen mid-close cancels `onGone`.
  useEffect(() => {
    if (open) {
      setSize("half");
      h.value = reduceMotion ? halfHeight : withSpring(halfHeight, SPRING);
    } else {
      setMenuOpen(false);
      setReady(false);
      h.value = withTiming(0, { duration: reduceMotion ? 1 : 220 }, (finished) => {
        if (finished) runOnJS(gone)();
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `gone` reads a ref
  }, [open, halfHeight, reduceMotion, h]);

  useEffect(() => () => void (toastTimer.current && clearTimeout(toastTimer.current)), []);

  const say = (words: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast(words);
    toastTimer.current = setTimeout(() => setToast(null), 2400);
  };

  const snap = (to: Size) => {
    setSize(to);
    h.value = withSpring(to === "full" ? fullHeight : halfHeight, SPRING);
  };

  const toggleSize = () => {
    void Haptics.selectionAsync();
    snap(size === "half" ? "full" : "half");
  };

  const close = () => {
    void Haptics.selectionAsync();
    onRequestClose();
  };

  const dragEnd = (to: "half" | "full" | "close") => {
    if (to === "close") {
      onRequestClose();
      return;
    }
    if (to !== size) void Haptics.selectionAsync();
    setSize(to);
  };

  const grab = Gesture.Pan()
    .activeOffsetY([-6, 6])
    .onStart(() => {
      start.value = h.value;
    })
    .onUpdate((e) => {
      const next = start.value - e.translationY;
      // Past full height it resists instead of stopping dead.
      h.value = next > fullHeight ? fullHeight + (next - fullHeight) * 0.25 : Math.max(0, next);
    })
    .onEnd((e) => {
      const projected = h.value - e.velocityY * 0.12;
      if (projected < halfHeight * 0.62) {
        runOnJS(dragEnd)("close");
        return;
      }
      const to = projected > (halfHeight + fullHeight) / 2 ? "full" : "half";
      h.value = withSpring(to === "full" ? fullHeight : halfHeight, { ...SPRING, velocity: -e.velocityY });
      runOnJS(dragEnd)(to);
    });

  const grabTap = Gesture.Tap()
    .maxDistance(6)
    .onEnd((_e, ok) => {
      if (ok) runOnJS(toggleSize)();
    });

  const drawerStyle = useAnimatedStyle(() => ({
    height: h.value,
    opacity: Math.min(1, h.value / 60),
  }));
  const shutterStyle = useAnimatedStyle(() => ({ transform: [{ scale: shutter.value }] }));
  const flashStyle = useAnimatedStyle(() => ({ opacity: flashOverlay.value }));

  const takePicture = async () => {
    if (capturing || !ready || !cameraRef.current) return;
    if (room() <= 0) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      say(`You can send up to ${maxPhotos} photos with one message.`);
      return;
    }
    setCapturing(true);
    setMenuOpen(false);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    flashOverlay.value = withSequence(withTiming(0.42, { duration: 60 }), withTiming(0, { duration: 260 }));
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.9 });
      if (!photo?.uri) {
        say("Couldn't take the photo. Try again.");
        return;
      }
      const result = await onShot({ uri: photo.uri, width: photo.width, height: photo.height });
      if (result === "added") {
        setShots((list) => [...list, photo.uri]);
      } else if (result === "full") {
        say(`You can send up to ${maxPhotos} photos with one message.`);
      } else if (result === "too-big") {
        say("That photo was too big to send with the others.");
      } else {
        say("Couldn't get that photo ready. Try again.");
      }
    } catch {
      say("Couldn't take the photo. Try again.");
    } finally {
      setCapturing(false);
    }
  };

  const lastShot = shots.at(-1);

  return (
    <Animated.View
      style={[styles.drawer, squircle(36), { bottom, backgroundColor: ink.drawerBg, borderColor: ink.borderSubtle }, drawerStyle]}
      accessibilityLabel={size === "full" ? "Camera, full height" : "Camera, half height"}
    >
      {live ? (
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing={facing}
          flash={flash}
          zoom={zoomed && facing === "back" ? ZOOM_2X : 0}
          mode="picture"
          animateShutter={false}
          onCameraReady={() => setReady(true)}
          onMountError={() => say("The camera couldn't start. Close it and try again.")}
        />
      ) : open && permission && !granted && permission.status !== "undetermined" ? (
        <View style={styles.permission}>
          <Text style={styles.permissionTitle}>
            {permission.canAskAgain ? "Let Feynest use the camera" : "Camera access is off for Feynest"}
          </Text>
          <Text style={styles.permissionBody}>
            {permission.canAskAgain
              ? "Take a photo here and it joins your message, ready to send to your Mac."
              : "Turn on Camera for Feynest in Settings to take photos here. Photos still works."}
          </Text>
          <Pressable
            onPress={() => (permission.canAskAgain ? void requestPermission() : void Linking.openSettings())}
            style={({ pressed }) => [styles.permissionBtn, { backgroundColor: ink.accent, opacity: pressed ? 0.8 : 1 }]}
            accessibilityRole="button"
          >
            <Text style={[styles.permissionBtnText, { color: ink.accentForeground }]}>
              {permission.canAskAgain ? "Allow camera" : "Open Settings"}
            </Text>
          </Pressable>
        </View>
      ) : null}

      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.flash, flashStyle]} />

      {/* Tapping the picture closes the options menu */}
      {menuOpen && <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} accessibilityLabel="Close camera options" />}

      <GestureDetector gesture={Gesture.Exclusive(grab, grabTap)}>
        <View style={styles.grabZone} accessibilityRole="button" accessibilityLabel="Resize camera" accessibilityHint="Tap to switch between half and full height">
          <View style={[styles.grabber, { backgroundColor: alpha(ink.text, 0.82) }]} />
        </View>
      </GestureDetector>

      <View style={styles.topRow} pointerEvents="box-none">
        <CamButton label="Close camera" onPress={close}>
          <X size={20} color={ink.text} strokeWidth={2.2} />
        </CamButton>
        <CamButton
          label="Camera options"
          onPress={() => {
            void Haptics.selectionAsync();
            setMenuOpen((v) => !v);
          }}
        >
          <MoreHorizontal size={20} color={ink.text} strokeWidth={2.4} />
        </CamButton>
      </View>

      {menuOpen && (
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(140)}
          exiting={reduceMotion ? undefined : FadeOut.duration(110)}
          style={styles.menuAnchor}
        >
          <GlassSurface radius={18} tintColor={alpha(ink.bg, 0.5)} style={[styles.menu, { borderColor: ink.border }]}>
            <Pressable
              onPress={() => {
                void Haptics.selectionAsync();
                setFacing((f) => (f === "back" ? "front" : "back"));
              }}
              style={({ pressed }) => [styles.menuRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
              accessibilityLabel={`Flip camera, now ${facing === "back" ? "back" : "front"}`}
            >
              <SwitchCamera size={16} color={ink.text} strokeWidth={1.95} />
              <Text style={styles.menuLabel}>Flip camera</Text>
              <Text style={styles.menuValue}>{facing === "back" ? "Back" : "Front"}</Text>
            </Pressable>
            <View style={[styles.menuSep, { backgroundColor: ink.borderSubtle }]} />
            <View style={styles.menuRow}>
              {flash === "off" ? <ZapOff size={16} color={ink.text} strokeWidth={1.95} /> : <Zap size={16} color={ink.text} strokeWidth={1.95} />}
              <Text style={styles.menuLabel}>Flash</Text>
              <Chips
                value={flash}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "on", label: "On" },
                  { value: "off", label: "Off" },
                ]}
                onChange={(v) => setFlash(v)}
                label="Flash"
              />
            </View>
            <View style={[styles.menuSep, { backgroundColor: ink.borderSubtle }]} />
            <View style={[styles.menuRow, facing === "front" && { opacity: 0.45 }]}>
              <Text style={styles.menuGlyph}>{zoomed ? "2×" : "1×"}</Text>
              <Text style={styles.menuLabel}>Zoom</Text>
              <Chips
                value={zoomed ? "2" : "1"}
                options={[
                  { value: "1", label: "1×" },
                  { value: "2", label: "2×" },
                ]}
                onChange={(v) => setZoomed(v === "2")}
                disabled={facing === "front"}
                label="Zoom"
              />
            </View>
          </GlassSurface>
        </Animated.View>
      )}

      {toast && (
        <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(160)} style={styles.toastWrap} pointerEvents="none">
          <View style={[styles.toast, { backgroundColor: alpha(ink.bg, 0.78), borderColor: ink.border }]}>
            <Text style={styles.toastText}>{toast}</Text>
          </View>
        </Animated.View>
      )}

      <View style={styles.bottomRow} pointerEvents="box-none">
        <CamButton
          label="Choose from Photos"
          size={48}
          onPress={() => {
            void Haptics.selectionAsync();
            onOpenLibrary();
          }}
        >
          <ImageIcon size={21} color={ink.text} strokeWidth={1.9} />
        </CamButton>

        <Pressable
          onPress={() => void takePicture()}
          onPressIn={() => {
            shutter.value = withSpring(0.9, SPRING);
          }}
          onPressOut={() => {
            shutter.value = withSpring(1, SPRING);
          }}
          disabled={!live || !ready || capturing}
          accessibilityRole="button"
          accessibilityLabel="Take photo"
        >
          <Animated.View style={[styles.shutterRing, { borderColor: alpha(ink.text, 0.92), opacity: live && ready ? 1 : 0.5 }, shutterStyle]}>
            <View style={[styles.shutterCore, { backgroundColor: ink.text, opacity: capturing ? 0.7 : 1 }]} />
          </Animated.View>
        </Pressable>

        {lastShot ? (
          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              snap("half");
            }}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={`${shots.length} ${shots.length === 1 ? "photo" : "photos"} added. Show the message.`}
          >
            <Animated.View key={lastShot} entering={reduceMotion ? undefined : FadeIn.duration(200)}>
              <Image source={{ uri: lastShot }} style={[styles.lastShot, { borderColor: ink.text }]} contentFit="cover" />
              <View style={[styles.shotBadge, { backgroundColor: ink.accent }]}>
                <Text style={[styles.shotBadgeText, { color: ink.accentForeground }]}>{shots.length}</Text>
              </View>
            </Animated.View>
          </Pressable>
        ) : (
          <View style={{ width: 48 }} />
        )}
      </View>
    </Animated.View>
  );
}

function CamButton({ label, onPress, size = CONTROL, children }: { label: string; onPress: () => void; size?: number; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({ opacity: pressed ? 0.75 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <GlassSurface
        radius={size / 2}
        shape="circle"
        effect="clear"
        interactive
        tintColor={alpha(ink.bg, 0.4)}
        style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
      >
        {children}
      </GlassSurface>
    </Pressable>
  );
}

function Chips<T extends string>({
  value,
  options,
  onChange,
  disabled,
  label,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <View style={[styles.chips, { backgroundColor: alpha(ink.text, 0.08) }]} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            disabled={disabled}
            onPress={() => {
              if (on) return;
              void Haptics.selectionAsync();
              onChange(o.value);
            }}
            style={[styles.chip, on && { backgroundColor: alpha(ink.text, 0.2) }]}
            accessibilityRole="radio"
            accessibilityState={{ checked: on, disabled }}
            accessibilityLabel={`${label} ${o.label}`}
          >
            <Text style={[styles.chipText, { color: on ? ink.text : ink.textSecondary }]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  drawer: {
    position: "absolute",
    left: 6,
    right: 6,
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth,
  },
  flash: { backgroundColor: ink.text },
  grabZone: { position: "absolute", top: 0, left: 64, right: 64, height: GRAB_ZONE, alignItems: "center", paddingTop: 8 },
  grabber: { width: 40, height: 5, borderRadius: 3 },
  topRow: { position: "absolute", top: 14, left: 14, right: 14, flexDirection: "row", justifyContent: "space-between" },
  menuAnchor: { position: "absolute", top: 14 + CONTROL + 8, right: 14 },
  menu: {
    minWidth: 236,
    paddingVertical: 4,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: ink.drawerBg,
    shadowOpacity: 0.4,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, minHeight: 46 },
  menuLabel: { flex: 1, color: ink.text, fontSize: 15, fontWeight: "600", letterSpacing: -0.15 },
  menuValue: { color: ink.textSecondary, fontSize: 14, fontWeight: "500" },
  menuGlyph: { width: 16, color: ink.text, fontSize: 11, fontWeight: "800", textAlign: "center" },
  menuSep: { height: StyleSheet.hairlineWidth, marginHorizontal: 12 },
  chips: { flexDirection: "row", borderRadius: 10, borderCurve: "continuous", padding: 2, gap: 2 },
  chip: { minWidth: 38, height: 28, paddingHorizontal: 8, borderRadius: 8, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  chipText: { fontSize: 13, fontWeight: "600" },
  toastWrap: { position: "absolute", left: 20, right: 20, bottom: 118, alignItems: "center" },
  toast: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  toastText: { color: ink.text, fontSize: 13, fontWeight: "500", textAlign: "center" },
  bottomRow: {
    position: "absolute",
    left: 22,
    right: 22,
    bottom: 22,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  shutterRing: {
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  shutterCore: { width: 62, height: 62, borderRadius: 31 },
  lastShot: { width: 48, height: 48, borderRadius: 12, borderCurve: "continuous", borderWidth: 2 },
  shotBadge: {
    position: "absolute",
    top: -6,
    right: -6,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  shotBadgeText: { fontSize: 11, fontWeight: "800" },
  permission: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    paddingTop: GRAB_ZONE + 8,
    paddingBottom: 104,
    gap: 8,
  },
  permissionTitle: { color: ink.text, fontSize: 17, fontWeight: "700", letterSpacing: -0.3, textAlign: "center" },
  permissionBody: { color: ink.textSecondary, fontSize: 14, lineHeight: 19, textAlign: "center" },
  permissionBtn: { marginTop: 8, height: 40, paddingHorizontal: 18, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  permissionBtnText: { fontSize: 15, fontWeight: "700" },
});
