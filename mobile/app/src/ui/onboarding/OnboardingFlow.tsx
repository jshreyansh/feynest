import { CameraView, useCameraPermissions } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import { ChevronLeft, Flashlight, QrCode, X } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { PairInvite } from "../../../../../shared/mobile-protocol";
import { readPairLink } from "../../link/pairLink";
import { GlassSurface, squircle } from "../Glass";
import { alpha, palettes, type, useTheme } from "../theme";
import { AmbientGlow } from "./AmbientGlow";
import { CopyBlock } from "./CopyBlock";
import { DOCK_BASE, dockLift, OnboardingDock, secondaryHeight } from "./OnboardingDock";
import { ChatShowcase } from "./showcase/ChatShowcase";
import { ChiefShowcase } from "./showcase/ChiefShowcase";
import { ConnectShowcase } from "./showcase/ConnectShowcase";
import { DecisionShowcase } from "./showcase/DecisionShowcase";
import { DevicesShowcase } from "./showcase/DevicesShowcase";
import { Fit, type ShowcaseProps } from "./showcase/Fit";
import { WorkdeskShowcase } from "./showcase/WorkdeskShowcase";
import { CONNECT_EXISTING_COPY, DEMO_START, initialOnboardingPage, LAST_BEAT, storyBeats, type BeatKey, type DemoPlan } from "./story";
import { useStoryPager } from "./useStoryPager";

export { initialOnboardingPage } from "./story";
const FEYNEST_MARK = require("../../../assets/agents/feynest-mark.png") as number;
/** The camera is dark whatever the phone's setting. */
const DARK = palettes.dark;

export type PairingStatus =
  | { kind: "idle" }
  | { kind: "pairing"; name: string }
  | { kind: "failed"; why: string };

/**
 * One stop: its showcase in whatever height is left over its words. The last two
 * stops slide with the dock as it rises, so the words never cross the dots.
 */
function StoryPage({ index, position, active, width, height, bottom, extra, hero, copy }: {
  index: number;
  position: SharedValue<number>;
  active: boolean;
  width: number;
  height: number;
  bottom: number;
  extra: number;
  hero: ReactNode;
  copy: ReactNode;
}) {
  const own = index === LAST_BEAT ? extra : 0;
  const follows = index >= LAST_BEAT - 1;
  const words = useAnimatedStyle(() => ({ transform: [{ translateY: follows ? own - dockLift(position.value, extra) : 0 }] }));
  const picture = useAnimatedStyle(() => ({ transform: [{ translateY: follows ? (own - dockLift(position.value, extra)) / 2 : 0 }] }));
  return (
    <View
      style={{ width, height, paddingBottom: bottom + DOCK_BASE + own }}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? "auto" : "no-hide-descendants"}
    >
      <Animated.View style={[styles.hero, picture]}>{hero}</Animated.View>
      <Animated.View style={[styles.words, words]}>{copy}</Animated.View>
    </View>
  );
}

export function OnboardingFlow({ existingCount, tour = false, canGoBack, status, onClearError, onPairInvite, onInvalidLink, onTrySample, onClose }: {
  existingCount: number;
  /** Opened as the Live Tour: it starts at the first stop and, with a Mac paired, ends on Done instead of Connect. */
  tour?: boolean;
  canGoBack: boolean;
  status: PairingStatus;
  onClearError: () => void;
  onPairInvite: (invite: PairInvite) => void;
  onInvalidLink: (reason: string) => void;
  onTrySample: () => void;
  onClose: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const pairing = status.kind === "pairing";
  const [hasMac, setHasMac] = useState(existingCount > 0);
  const skipIntro = hasMac && !tour;
  const finish = hasMac && tour;
  const beats = storyBeats(hasMac ? 1 : 0, tour);
  const lastStop = beats.length - 1;
  const [screenHeight, setScreenHeight] = useState(window.height);
  const [pages, setPages] = useState({ width: window.width, height: 0 });
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  const [torch, setTorch] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const scanLock = useRef(false);
  const [demo, setDemo] = useState(DEMO_START);

  const { scrollRef, position, nearest, contentOffset, onScroll, onMomentumScrollEnd, onContentSizeChange, goTo } = useStoryPager({
    initialPage: initialOnboardingPage(existingCount, tour),
    last: lastStop,
    width: pages.width,
    reduceMotion,
  });
  const locked = skipIntro || pairing || scannerOpen || pasteOpen;
  // Opened over the app it's a sheet, which already starts below the status bar.
  const inSheet = Platform.OS === "ios" && screenHeight < window.height - 20;
  const top = (inSheet ? 6 : insets.top) + 8;
  const bottom = Math.max(insets.bottom + 6, 18);
  const extra = finish ? 0 : secondaryHeight(!skipIntro);

  const choosePlan = useCallback((choice: DemoPlan) => setDemo({ choice, approved: false }), []);
  const approveDemo = useCallback(() => setDemo((d) => ({ ...d, approved: true })), []);
  const resetDemo = useCallback(() => setDemo(DEMO_START), []);

  // A first pairing adds a Mac just before this screen closes: don't turn into "Add a Mac" on the way out.
  useEffect(() => {
    if (!pairing) setHasMac(existingCount > 0);
  }, [existingCount, pairing]);

  useEffect(() => {
    if (skipIntro) goTo(lastStop, { instant: true });
  }, [skipIntro, goTo, lastStop]);

  useEffect(() => {
    if (status.kind === "pairing" || status.kind === "failed") {
      setScannerOpen(false);
      setPasteOpen(false);
      goTo(lastStop, { instant: true });
    }
  }, [status.kind, goTo, lastStop]);

  const openScanner = () => {
    onClearError();
    scanLock.current = false;
    setTorch(false);
    void Haptics.selectionAsync();
    setScannerOpen(true);
  };

  const handleBarcode = ({ data }: { data: string }) => {
    if (scanLock.current || status.kind === "pairing") return;
    const invite = readPairLink(data);
    if (invite) {
      scanLock.current = true;
      setScannerOpen(false);
      onPairInvite(invite);
    } else {
      scanLock.current = true;
      setScannerOpen(false);
      onInvalidLink("That QR code isn’t a Feynest pairing code. Open Settings → Phone in Feynest on your Mac.");
    }
  };

  const handlePasteAction = async () => {
    onClearError();
    setPasteErr(null);
    void Haptics.selectionAsync();
    try {
      const clip = (await Clipboard.getStringAsync()).trim();
      const invite = clip ? readPairLink(clip) : null;
      if (invite) {
        onPairInvite(invite);
        return;
      }
      setPasteDraft(clip.startsWith("feynest://") ? clip : "");
    } catch {
      setPasteDraft("");
    }
    setPasteOpen(true);
  };

  const submitManualLink = () => {
    const invite = readPairLink(pasteDraft);
    if (!invite) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setPasteErr("Paste the full feynest://pair link copied from Feynest on your Mac.");
      return;
    }
    setPasteErr(null);
    setPasteOpen(false);
    onPairInvite(invite);
  };

  const showcase = (key: BeatKey, props: ShowcaseProps) => {
    switch (key) {
      case "workdesk":
        return <WorkdeskShowcase {...props} />;
      case "chat":
        return <ChatShowcase {...props} />;
      case "chief":
        return <ChiefShowcase {...props} demo={demo} />;
      case "decide":
        return <DecisionShowcase demo={demo} onChoose={choosePlan} onApprove={approveDemo} onReset={resetDemo} />;
      case "devices":
        return <DevicesShowcase {...props} onPairPress={finish ? openScanner : () => goTo(lastStop)} pairHint={finish ? "Opens the scanner" : "Shows how pairing works"} />;
      case "connect":
        return <ConnectShowcase {...props} />;
    }
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg }]} onLayout={(e) => setScreenHeight(e.nativeEvent.layout.height)}>
      <StatusBar style={dark ? "light" : "dark"} />
      <AmbientGlow position={position} width={pages.width} />

      <View style={[styles.topBar, { paddingTop: top }]}>
        <View style={styles.brandRow}>
          <Image source={FEYNEST_MARK} style={styles.brandMark} contentFit="contain" tintColor={c.text} transition={0} />
          <Text style={[styles.brandName, { color: c.text }]}>Feynest</Text>
        </View>
        {canGoBack || finish ? (
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={tour ? "Close tour" : "Close onboarding"} hitSlop={10}>
            <GlassSurface radius={18} shape="circle" effect="clear" interactive style={styles.closeBtn}>
              <X size={17} color={c.text} />
            </GlassSurface>
          </Pressable>
        ) : nearest !== lastStop ? (
          <Pressable onPress={() => goTo(lastStop)} accessibilityRole="button" accessibilityLabel="Skip to Connect" hitSlop={8}>
            <GlassSurface radius={18} effect="clear" interactive style={styles.skipPill}>
              <Text style={[styles.skipText, { color: c.text }]}>Skip</Text>
            </GlassSurface>
          </Pressable>
        ) : (
          <View style={styles.topSpacer} />
        )}
      </View>

      <View
        style={styles.pager}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          setPages({ width, height });
        }}
      >
        {pages.height > 0 && (
          <Animated.ScrollView
            ref={scrollRef}
            horizontal
            pagingEnabled
            bounces
            decelerationRate="fast"
            showsHorizontalScrollIndicator={false}
            scrollEventThrottle={16}
            contentInsetAdjustmentBehavior="never"
            scrollEnabled={!locked}
            contentOffset={contentOffset}
            onScroll={onScroll}
            onMomentumScrollEnd={onMomentumScrollEnd}
            onContentSizeChange={onContentSizeChange}
          >
            {beats.map((beat, index) => {
              const last = index === lastStop;
              // Adding a Mac opens on Connect and stays there: the other stops only hold their place.
              if (skipIntro && !last) return <View key={beat.key} style={{ width: pages.width }} />;
              return (
                <StoryPage
                  key={beat.key}
                  index={index}
                  position={position}
                  active={nearest === index}
                  width={pages.width}
                  height={pages.height}
                  bottom={bottom}
                  extra={extra}
                  hero={<Fit>{(room) => showcase(beat.key, { active: nearest === index, index, position, room })}</Fit>}
                  copy={
                    <CopyBlock
                      beat={skipIntro ? CONNECT_EXISTING_COPY : beat}
                      narrow={pages.width < 390}
                      busy={last && status.kind === "pairing" ? `Pairing with ${status.name}…` : undefined}
                      error={last && status.kind === "failed" ? status.why : undefined}
                    />
                  }
                />
              );
            })}
          </Animated.ScrollView>
        )}
      </View>

      <OnboardingDock
        beats={beats}
        position={position}
        nearest={nearest}
        bottom={bottom}
        showSteps={!skipIntro}
        showSample={!skipIntro}
        finish={finish}
        busy={pairing}
        goTo={goTo}
        onScan={openScanner}
        onTrySample={onTrySample}
        onPaste={() => void handlePasteAction()}
        onDone={onClose}
      />

      {/* Full-bleed Liquid Glass QR Scanner Modal (camera mounts ONLY when user taps Scan QR Code) */}
      <Modal
        visible={scannerOpen}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={() => setScannerOpen(false)}
      >
        <View style={[styles.scannerRoot, { backgroundColor: DARK.bg }]}>
          {scannerOpen && permission?.granted ? (
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              enableTorch={torch}
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={handleBarcode}
            />
          ) : (
            <View style={styles.permCenter}>
              <GlassSurface radius={26} effect="regular" scheme="dark" style={styles.permCard}>
                <QrCode size={28} color={DARK.text} />
                <Text style={[styles.permTitle, { color: DARK.text }]}>Allow Camera</Text>
                <Text style={[styles.permBody, { color: DARK.textSecondary }]}>
                  Feynest uses the camera only to scan your Mac’s pairing QR code.
                </Text>
                <Pressable
                  onPress={() =>
                    permission?.canAskAgain
                      ? void requestPermission()
                      : void Linking.openSettings()
                  }
                  style={({ pressed }) => [
                    styles.permBtn,
                    squircle(14),
                    { backgroundColor: DARK.accent, opacity: pressed ? 0.82 : 1 },
                  ]}
                  accessibilityRole="button"
                >
                  <Text style={[styles.permBtnText, { color: DARK.accentForeground }]}>
                    {permission?.canAskAgain === false ? "Open Settings" : "Continue"}
                  </Text>
                </Pressable>
              </GlassSurface>
            </View>
          )}

          {/* Top floating glass bar */}
          <View style={[styles.scannerTopBar, { paddingTop: insets.top + 10 }]}>
            <Pressable
              onPress={() => setScannerOpen(false)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="Close scanner"
            >
              <GlassSurface radius={20} effect="clear" scheme="dark" interactive style={styles.scannerBackBtn}>
                <ChevronLeft size={18} color={DARK.text} />
                <Text style={[styles.scannerBackText, { color: DARK.text }]}>Back</Text>
              </GlassSurface>
            </Pressable>

            {permission?.granted ? (
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  setTorch((t) => !t);
                }}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={torch ? "Turn off flashlight" : "Turn on flashlight"}
              >
                <GlassSurface
                  radius={20}
                  shape="circle"
                  effect="clear"
                  scheme="dark"
                  interactive
                  style={styles.scannerIconBtn}
                >
                  <Flashlight size={18} color={torch ? DARK.amber : DARK.text} />
                </GlassSurface>
              </Pressable>
            ) : (
              <View style={styles.topSpacer} />
            )}
          </View>

          {/* Crisp centered scan reticle */}
          {permission?.granted && (
            <View pointerEvents="none" style={styles.reticleWrap}>
              <View style={[styles.reticleBox, squircle(30), { borderColor: alpha(DARK.text, 0.72) }]}>
                <View style={[styles.cornerTL, { borderColor: DARK.text }]} />
                <View style={[styles.cornerTR, { borderColor: DARK.text }]} />
                <View style={[styles.cornerBL, { borderColor: DARK.text }]} />
                <View style={[styles.cornerBR, { borderColor: DARK.text }]} />
              </View>
            </View>
          )}

          {/* Bottom floating glass instructions */}
          <View style={[styles.scannerBottomBar, { paddingBottom: insets.bottom + 18 }]}>
            <GlassSurface radius={22} effect="regular" scheme="dark" style={styles.scannerHintCard}>
              <Text style={[styles.scannerHintTitle, { color: DARK.text }]}>
                Point at your Mac’s QR code
              </Text>
              <Text style={[styles.scannerHintSub, { color: DARK.textSecondary }]}>
                In Feynest on Mac, open Settings → Phone.
              </Text>
            </GlassSurface>
          </View>
        </View>
      </Modal>

      {/* Paste Pairing Link Sheet */}
      <Modal
        visible={pasteOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setPasteOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={[styles.pasteBackdrop, { backgroundColor: alpha(DARK.bg, 0.62) }]}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPasteOpen(false)} />
          <View
            style={[
              styles.pasteCard,
              squircle(24),
              { backgroundColor: c.surfaceElevated, borderColor: c.border },
            ]}
          >
            <View style={styles.pasteHead}>
              <Text style={[styles.pasteTitle, { color: c.text }]}>Paste pairing link</Text>
              <Pressable
                onPress={() => setPasteOpen(false)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Close paste dialog"
              >
                <X size={18} color={c.textSecondary} />
              </Pressable>
            </View>
            <Text style={[styles.pasteBody, { color: c.textSecondary }]}>
              Paste a feynest://pair link sent from your Mac.
            </Text>
            <TextInput
              value={pasteDraft}
              onChangeText={(t) => {
                setPasteDraft(t);
                if (pasteErr) setPasteErr(null);
              }}
              placeholder="feynest://pair?..."
              placeholderTextColor={c.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              returnKeyType="go"
              onSubmitEditing={submitManualLink}
              style={[
                styles.pasteInput,
                squircle(14),
                {
                  color: c.text,
                  backgroundColor: c.bg,
                  borderColor: pasteErr ? c.red : c.border,
                },
              ]}
            />
            {pasteErr && <Text style={[styles.pasteErrText, { color: c.red }]}>{pasteErr}</Text>}
            <Pressable
              onPress={submitManualLink}
              style={({ pressed }) => [
                styles.pasteBtn,
                squircle(14),
                { backgroundColor: c.accent, opacity: pressed ? 0.84 : 1 },
              ]}
              accessibilityRole="button"
            >
              <Text style={[styles.pasteBtnText, { color: c.accentForeground }]}>Connect</Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, overflow: "hidden" },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 24, paddingBottom: 8 },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  brandMark: { width: 21, height: 23 },
  brandName: { fontSize: 18, fontWeight: "600", letterSpacing: -0.6 },
  skipPill: { height: 36, paddingHorizontal: 16, justifyContent: "center" },
  skipText: { fontSize: 14, fontWeight: "600" },
  closeBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  topSpacer: { width: 36, height: 36 },
  pager: { flex: 1 },
  hero: { flex: 1 },
  words: { flexShrink: 0 },
  // Scanner modal
  scannerRoot: { flex: 1 },
  scannerTopBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
  },
  scannerBackBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: 10,
    paddingRight: 14,
    paddingVertical: 9,
  },
  scannerBackText: { fontSize: 15, fontWeight: "600" },
  scannerIconBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  reticleWrap: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  reticleBox: {
    width: 248,
    height: 248,
    borderWidth: 1.5,
    position: "relative",
  },
  cornerTL: {
    position: "absolute",
    top: -2,
    left: -2,
    width: 28,
    height: 28,
    borderTopWidth: 4,
    borderLeftWidth: 4,
    borderTopLeftRadius: 24,
  },
  cornerTR: {
    position: "absolute",
    top: -2,
    right: -2,
    width: 28,
    height: 28,
    borderTopWidth: 4,
    borderRightWidth: 4,
    borderTopRightRadius: 24,
  },
  cornerBL: {
    position: "absolute",
    bottom: -2,
    left: -2,
    width: 28,
    height: 28,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
    borderBottomLeftRadius: 24,
  },
  cornerBR: {
    position: "absolute",
    bottom: -2,
    right: -2,
    width: 28,
    height: 28,
    borderBottomWidth: 4,
    borderRightWidth: 4,
    borderBottomRightRadius: 24,
  },
  scannerBottomBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 22,
  },
  scannerHintCard: {
    paddingHorizontal: 18,
    paddingVertical: 16,
    alignItems: "center",
    gap: 4,
  },
  scannerHintTitle: { fontSize: 15, fontWeight: "700", letterSpacing: -0.2 },
  scannerHintSub: { fontSize: 13, textAlign: "center" },
  permCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 26,
  },
  permCard: {
    width: "100%",
    alignItems: "center",
    padding: 24,
    gap: 12,
  },
  permTitle: { fontSize: 18, fontWeight: "700", letterSpacing: -0.3 },
  permBody: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  permBtn: {
    marginTop: 6,
    paddingHorizontal: 24,
    paddingVertical: 13,
  },
  permBtnText: { fontSize: 15, fontWeight: "700" },

  // Paste link dialog
  pasteBackdrop: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 22,
  },
  pasteCard: {
    padding: 20,
    gap: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pasteHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  pasteTitle: { fontSize: 17, fontWeight: "700", letterSpacing: -0.3 },
  pasteBody: { fontSize: 13.5, lineHeight: 19 },
  pasteInput: {
    fontFamily: type.mono,
    fontSize: 12.5,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderWidth: 1,
  },
  pasteBtn: { minHeight: 52, alignItems: "center", justifyContent: "center" },
  pasteBtnText: { fontSize: 16, fontWeight: "600", letterSpacing: -0.2 },
  pasteErrText: { fontSize: 12.5, lineHeight: 17 },
});
