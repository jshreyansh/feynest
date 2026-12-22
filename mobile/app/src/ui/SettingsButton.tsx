import * as Haptics from "expo-haptics";
import { router } from "expo-router";
import { Settings } from "lucide-react-native";
import { Pressable, StyleSheet, View } from "react-native";
import { useUpdatesState } from "../updates";
import { GlassSurface } from "./Glass";
import { useTheme } from "./theme";

/** The header's right-hand button, a mirror of the sidebar button on the left. A green dot means an update is ready. */
export function SettingsButton() {
  const { c } = useTheme();
  const updateReady = useUpdatesState().ready;
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        router.push("/settings");
      }}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={updateReady ? "Settings, update ready" : "Settings"}
      style={({ pressed }) => ({ opacity: pressed ? 0.78 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] })}
    >
      <GlassSurface radius={22} shape="circle" effect="clear" interactive style={styles.button}>
        <Settings size={19} color={c.text} />
      </GlassSurface>
      {updateReady && <View style={[styles.dot, { backgroundColor: c.green, borderColor: c.bg }]} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  dot: { position: "absolute", top: 0, right: 0, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
});
