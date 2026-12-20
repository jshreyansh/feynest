import { CameraView, useCameraPermissions } from "expo-camera";
import * as Haptics from "expo-haptics";
import { router, useLocalSearchParams } from "expo-router";
import { X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { PairInvite } from "../../../../shared/mobile-protocol";
import { macLink } from "../link/app";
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
    <View style={[styles.screen, { backgroundColor: c.bg, paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}>
      <View style={styles.head}>
        <Text style={[styles.title, { color: c.text }]}>Connect your Mac</Text>
        {router.canGoBack() && (
          <Pressable onPress={() => router.back()} hitSlop={12} accessibilityLabel="Close">
            <X size={22} color={c.textSecondary} />
          </Pressable>
        )}
      </View>
      <Text style={[styles.body, { color: c.textSecondary }]}>In Feynest on your Mac, open Settings, then Phone, and scan the code it shows.</Text>

      <View style={[styles.camera, { backgroundColor: c.surface, borderColor: c.border }]}>
        {state.kind === "pairing" ? (
          <View style={styles.center}>
            <ActivityIndicator color={c.text} />
            <Text style={[styles.body, { color: c.text }]}>Pairing with {state.name}</Text>
          </View>
        ) : !permission ? null : permission.granted ? (
          <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={state.kind === "scanning" ? scanned : undefined} />
        ) : (
          <View style={styles.center}>
            <Text style={[styles.body, { color: c.textSecondary, textAlign: "center" }]}>Feynest uses the camera only to read the code.</Text>
            <Pressable
              onPress={() => (permission.canAskAgain ? void requestPermission() : void Linking.openSettings())}
              style={[styles.button, { backgroundColor: c.accent }]}
              accessibilityRole="button"
            >
              <Text style={[styles.buttonText, { color: c.accentForeground }]}>{permission.canAskAgain ? "Allow the camera" : "Open Settings"}</Text>
            </Pressable>
          </View>
        )}
      </View>

      {state.kind === "failed" && (
        <View style={{ gap: 10 }}>
          <Text style={[styles.body, { color: c.red }]}>{state.why}</Text>
          <Pressable onPress={() => setState({ kind: "scanning" })} style={[styles.button, { backgroundColor: c.surfaceHover, alignSelf: "flex-start" }]} accessibilityRole="button">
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
  title: { fontSize: 24, fontWeight: "700" },
  body: { fontSize: type.small, lineHeight: 20 },
  camera: { aspectRatio: 1, borderRadius: 24, overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14, padding: 24 },
  button: { paddingHorizontal: 18, paddingVertical: 11, borderRadius: 12 },
  buttonText: { fontSize: type.small, fontWeight: "600" },
});
