import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import Animated, { Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isNativeAvatarAvailable } from "../../../modules/feynest-avatar";
import { glassesConfig } from "../../voice/glassesConfig";
import { glassesSession, useGlasses } from "../../voice/glassesSession";
import { GlassSurface, squircle } from "../Glass";
import { alpha, palettes, type } from "../theme";
import { AvatarPicker, NameField } from "./CompanionPicker";
import { CompanionPortrait } from "./CompanionPortrait";

/** Dark like the call it opens. */
const c = palettes.dark;
const RADIUS = 34;

/**
 * The first Talk: who it is and what to call it, then straight into the
 * conversation. Shown once. The card is moved, never faded: Liquid Glass loses its backdrop under
 * an animated opacity.
 */
function SetupCard() {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const still = useReducedMotion();
  const [name, setName] = useState(() => glassesConfig().companionName);
  const [avatar, setAvatar] = useState(() => glassesConfig().companionAvatar);
  const [leaving, setLeaving] = useState(false);
  const down = useSharedValue(1);

  useEffect(() => {
    down.value = still ? 0 : withSpring(0, { damping: 24, stiffness: 210, mass: 0.9 });
  }, [down, still]);

  // Everything above the name is taller than what the keyboard leaves: go to the name and Start.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidShow", () => scroll.current?.scrollToEnd({ animated: !still }));
    return () => sub.remove();
  }, [still]);

  const leave = (then: () => void) => {
    if (leaving) return;
    setLeaving(true);
    Keyboard.dismiss();
    down.value = withTiming(1, { duration: still ? 0 : 220, easing: Easing.in(Easing.cubic) }, () => runOnJS(then)());
  };
  const start = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    leave(() => glassesSession().finishSetup({ companionName: name, companionAvatar: avatar }));
  };
  const skip = () => {
    void Haptics.selectionAsync();
    leave(() => glassesSession().finishSetup());
  };
  const close = () => leave(() => glassesSession().closeSetup());

  const card = useAnimatedStyle(() => ({ transform: [{ translateY: down.value * height }] }));
  const shade = useAnimatedStyle(() => ({ opacity: 1 - Math.min(1, Math.max(0, down.value)) }));

  return (
    <Modal visible transparent animationType="none" onRequestClose={close} statusBarTranslucent>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: alpha(c.drawerBg, 0.6) }, shade]} />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={[styles.room, { paddingTop: insets.top + 8 }]}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => (Keyboard.isVisible() ? Keyboard.dismiss() : close())}
          accessibilityRole="button"
          accessibilityLabel="Close without starting"
        />
        <Animated.View style={[styles.card, squircle(RADIUS), { marginBottom: Math.max(insets.bottom - 14, 8) }, card]} accessibilityViewIsModal>
          <GlassSurface radius={RADIUS} scheme="dark" style={StyleSheet.absoluteFill} />
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: alpha(c.bg, 0.7) }]} />
          <ScrollView ref={scroll} bounces={false} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.content}>
            <View style={styles.portrait}>
              <CompanionPortrait choice={avatar} size={height < 700 ? 72 : 112} />
            </View>
            {/* An older build has nobody to choose between. */}
            {isNativeAvatarAvailable() && <AvatarPicker value={avatar} onChange={setAvatar} c={c} />}
            <Text style={[styles.ask, { color: c.text }]} accessibilityRole="header">
              What should I be called?
            </Text>
            <NameField value={name} onChange={setName} c={c} />
            <Pressable
              onPress={start}
              disabled={leaving}
              accessibilityRole="button"
              accessibilityLabel="Start talking"
              style={({ pressed }) => [styles.start, squircle(18), { backgroundColor: c.accent, transform: [{ scale: pressed ? 0.98 : 1 }] }]}
            >
              <Text style={[styles.startText, { color: c.accentForeground }]}>Start talking</Text>
            </Pressable>
            <Text style={[styles.note, { color: c.textSecondary }]}>Tap to talk — never listens without you.</Text>
          </ScrollView>
          <Pressable
            onPress={skip}
            disabled={leaving}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Skip"
            accessibilityHint="Changes nothing, and starts talking"
            style={({ pressed }) => [styles.skip, { transform: [{ scale: pressed ? 0.96 : 1 }] }]}
          >
            <Text style={[styles.skipText, { color: c.textSecondary }]}>Skip</Text>
          </Pressable>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * iOS shows a modal only from the screen in front. So each place that can
 * open this holds one: the app itself, and the companion's own page.
 */
export function CompanionSetup() {
  return useGlasses((v) => v.setupOpen) ? <SetupCard /> : null;
}

const styles = StyleSheet.create({
  room: { flex: 1, justifyContent: "flex-end", paddingHorizontal: 8 },
  card: { flexShrink: 1, overflow: "hidden", width: "100%", maxWidth: 460, alignSelf: "center" },
  content: { paddingHorizontal: 22, paddingTop: 48, paddingBottom: 20, gap: 16 },
  portrait: { alignItems: "center", paddingBottom: 18 },
  ask: { fontSize: 22, fontWeight: "600", letterSpacing: -0.4, textAlign: "center" },
  start: { height: 52, alignItems: "center", justifyContent: "center", marginTop: 4 },
  startText: { fontSize: type.body, fontWeight: "600" },
  note: { fontSize: type.caption, textAlign: "center" },
  skip: { position: "absolute", top: 8, right: 10, minHeight: 44, paddingHorizontal: 12, justifyContent: "center" },
  skipText: { fontSize: type.small, fontWeight: "500" },
});
