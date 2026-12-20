import { Image } from "expo-image";
import { ImageOff } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../../link/app";
import { useTheme } from "../theme";

/** A picture in the chat: one the Mac names by ref (fetched once), or one on this phone. Tap to see it whole. */
export function Picture({ terminalId, refName, uri, width, height, small }: { terminalId: string; refName?: string; uri?: string; width?: number; height?: number; small?: boolean }) {
  const { c } = useTheme();
  const key = refName ? `${terminalId}|${refName}` : "";
  const fetched = useLink((s) => (key ? s.images[key] : undefined));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (refName) macLink().requestImage(terminalId, refName);
  }, [terminalId, refName]);
  const source = uri ?? (fetched?.state === "ready" ? fetched.uri : null);
  const w = width ?? (fetched?.state === "ready" ? fetched.width : undefined);
  const h = height ?? (fetched?.state === "ready" ? fetched.height : undefined);
  const ratio = w && h ? Math.max(0.5, Math.min(2, w / h)) : 4 / 3;
  const box = [styles.box, { backgroundColor: c.surface, borderColor: c.border, aspectRatio: ratio }, small ? styles.small : styles.full];
  if (!source) {
    return (
      <View style={[box, styles.center]}>
        {fetched?.state === "missing" ? <ImageOff size={20} color={c.textMuted} /> : <ActivityIndicator color={c.textMuted} />}
      </View>
    );
  }
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="imagebutton" accessibilityLabel="Picture">
        <Image source={{ uri: source }} style={box} contentFit="cover" transition={150} />
      </Pressable>
      <Viewer uri={source} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function Viewer({ uri, open, onClose }: { uri: string; open: boolean; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]} onPress={onClose}>
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  full: { width: "100%", maxWidth: 320 },
  small: { width: 150 },
  center: { alignItems: "center", justifyContent: "center" },
  viewer: { flex: 1, backgroundColor: "black" },
});
