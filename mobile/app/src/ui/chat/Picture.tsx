import { Image } from "expo-image";
import { ImageOff } from "lucide-react-native";
import { memo, useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../../link/app";
import { squircle } from "../Glass";
import { ShimmerBox } from "../Skeleton";
import { useTheme } from "../theme";

/** A picture in the chat: one the Mac names by ref (fetched once), or one on this phone. Tap to see it whole. */
export const Picture = memo(function Picture({ terminalId, refName, uri, width, height, small }: { terminalId: string; refName?: string; uri?: string; width?: number; height?: number; small?: boolean }) {
  const { c } = useTheme();
  const key = terminalId && refName ? `${terminalId}|${refName}` : "";
  const fetched = useLink((s) => (key ? s.images[key] : undefined));
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (terminalId && refName) macLink().requestImage(terminalId, refName);
  }, [terminalId, refName]);
  const source = uri ?? (fetched?.state === "ready" ? fetched.uri : null);
  const w = width ?? (fetched?.state === "ready" ? fetched.width : undefined);
  const h = height ?? (fetched?.state === "ready" ? fetched.height : undefined);
  const ratio = w && h ? Math.max(0.5, Math.min(2, w / h)) : 4 / 3;
  const box = [styles.box, squircle(16), { backgroundColor: c.surface, borderColor: c.border, aspectRatio: ratio }, small ? styles.small : styles.full];
  if (!source) {
    return (
      <View style={[box, styles.center]}>
        {fetched?.state === "missing" || (!terminalId && !uri) ? (
          <ImageOff size={20} color={c.textMuted} />
        ) : (
          <ShimmerBox width="100%" height={small ? 112 : 196} radius={16} />
        )}
      </View>
    );
  }
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="imagebutton" accessibilityLabel="Picture">
        <Image source={{ uri: source }} style={box} contentFit="cover" transition={150} />
      </Pressable>
      {open && <Viewer uri={source} onClose={() => setOpen(false)} />}
    </>
  );
});

function Viewer({ uri, onClose }: { uri: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.viewer, { paddingTop: insets.top, paddingBottom: insets.bottom }]} onPress={onClose}>
        <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" />
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  full: { width: "100%", maxWidth: 320 },
  small: { width: 150 },
  center: { alignItems: "center", justifyContent: "center" },
  viewer: { flex: 1, backgroundColor: "black" },
});
