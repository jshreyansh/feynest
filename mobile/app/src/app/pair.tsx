import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { PairInvite } from "../../../../shared/mobile-protocol";
import { macLink, useLink } from "../link/app";
import { readPairLink } from "../link/pairLink";
import { type, useTheme } from "../ui/theme";

/**
 * Pairing: scan the QR code in Feynest's Settings > Phone on the Mac, or
 * open the feynest://pair link it holds (the iPhone camera does that). The
 * phone proves it saw the code and the Mac proves it showed it; nothing
 * else is needed, and no account.
 */
export default function PairScreen() {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<Record<string, string>>();
  const existingCount = useLink((s) => s.devices.length);
  const [permission, requestPermission] = useCameraPermissions();
  const [state, setState] = useState<{ kind: "scanning" } | { kind: "pairing"; name: string } | { kind: "failed"; why: string }>({ kind: "scanning" });
  const busy = useRef(false);

  const start = async (invite: PairInvite) => {
    if (busy.current) return;
    busy.current = true;
    void Haptics.selectionAsync();
    setState({ kind: "pairing", name: invite.macName });
    try {
      await macLink().pair(invite);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace("/");
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setState({ kind: "failed", why: e instanceof Error ? e.message : "Pairing didn't work." });
    } finally {
      busy.current = false;
    }
  };

  // Opened from the link itself.
  useEffect(() => {
    if (!params.m || !params.r) return;
    const query = Object.entries(params)
      .filter(([, v]) => typeof v === "string")
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    const invite = readPairLink(`feynest://pair?${query}`);
    if (invite) void start(invite);
    else setState({ kind: "failed", why: "That link isn't a Feynest pairing link. Make a new code on your Mac." });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.m, params.r]);

  const scanned = ({ data }: { data: string }) => {
    if (state.kind !== "scanning" || busy.current) return;
    const invite = readPairLink(data);
    if (invite) void start(invite);
    else setState({ kind: "failed", why: "That QR code isn't a Feynest pairing code. Open Settings > Phone in Feynest on your Mac." });
  };

  return (
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 20 }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>{existingCount > 0 ? "Pair another device" : "Connect your Mac"}</Text>
        {router.canGoBack() && (
          <Pressable
            onPress={() => router.back()}
            hitSlop={12}
            style={({ pressed }) => [styles.closeBtn, { backgroundColor: pressed ? c.surfaceHover : c.surfaceElevated }]}
            accessibilityLabel="Close"
          >
            <X size={18} color={c.textSecondary} />
          </Pressable>
        )}
      </View>
      <Text style={[styles.body, { color: c.textSecondary }]}>
        {existingCount > 0
          ? "In Feynest on the other Mac, open Settings → Phone and scan the QR code. Your existing paired Macs stay connected."
          : "In Feynest on your Mac, open Settings → Phone and scan the QR code. No account or sign-in required."}
      </Text>

      <View style={[styles.camera, { backgroundColor: c.surfaceElevated, borderColor: c.border }]}>
        {state.kind === "pairing" ? (
          <View style={styles.center}>
            <ActivityIndicator color={c.text} />
            <Text style={[styles.body, { color: c.text }]}>Pairing with {state.name}…</Text>
          </View>
        ) : !permission ? null : permission.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={state.kind === "scanning" ? scanned : undefined} />
        ) : (
          <View style={styles.center}>
            <Text style={[styles.body, { color: c.textSecondary, textAlign: "center" }]}>Feynest uses the camera only to scan your Mac's pairing code.</Text>
            <Pressable
              onPress={() => (permission.canAskAgain ? void requestPermission() : void Linking.openSettings())}
              style={[styles.button, { backgroundColor: c.accent }]}
              accessibilityRole="button"
            >
              <Text style={[styles.buttonText, { color: c.accentForeground }]}>{permission.canAskAgain ? "Allow Camera" : "Open Settings"}</Text>
            </Pressable>
          </View>
        )}
      </View>

      {state.kind === "failed" && (
        <View style={[styles.errCard, { backgroundColor: c.redSoft, borderColor: c.borderSubtle }]}>
          <Text style={[styles.body, { color: c.red }]}>{state.why}</Text>
          <Pressable onPress={() => setState({ kind: "scanning" })} style={[styles.button, { backgroundColor: c.surfaceElevated, alignSelf: "flex-start" }]} accessibilityRole="button">
            <Text style={[styles.buttonText, { color: c.text }]}>Scan again</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20, gap: 14 },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: 26, fontWeight: "700", letterSpacing: -0.4 },
  closeBtn: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  body: { fontSize: type.small, lineHeight: 20 },
  camera: { aspectRatio: 1, borderRadius: 24, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 24 },
  button: { paddingHorizontal: 18, paddingVertical: 11, borderRadius: 12 },
  buttonText: { fontSize: type.small, fontWeight: "600" },
  errCard: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 10 },
});
