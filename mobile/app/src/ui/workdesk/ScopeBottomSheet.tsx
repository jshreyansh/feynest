import * as Haptics from "expo-haptics";
import { Check, Laptop, Minus } from "lucide-react-native";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../../link/app";
import { scopeKey, type DeviceSummary } from "../../link/multiHostManager";
import { squircle } from "../Glass";
import { useTheme } from "../theme";

export function formatScopeSummary(
  devices: readonly DeviceSummary[],
  hubScope: Readonly<Record<string, boolean>>,
): { label: string; selectedWorkdeskCount: number; selectedDeviceCount: number } {
  let wdCount = 0;
  let totalWd = 0;
  const devIds = new Set<string>();
  let singleWdName = "";

  for (const d of devices) {
    for (const w of d.workdesks) {
      totalWd += 1;
      if (hubScope[scopeKey(d.macId, w.workdeskId)]) {
        wdCount += 1;
        devIds.add(d.macId);
        singleWdName = w.name;
      }
    }
  }

  if (wdCount === 0) return { label: "Select scope", selectedWorkdeskCount: 0, selectedDeviceCount: 0 };
  if (wdCount === 1) return { label: singleWdName, selectedWorkdeskCount: 1, selectedDeviceCount: 1 };
  if (totalWd > 1 && wdCount === totalWd) {
    return {
      label: devices.length > 1 ? `All · ${devices.length} devices` : "All workdesks",
      selectedWorkdeskCount: wdCount,
      selectedDeviceCount: devIds.size,
    };
  }
  if (devIds.size > 1) {
    return {
      label: `${wdCount} workdesks · ${devIds.size} devices`,
      selectedWorkdeskCount: wdCount,
      selectedDeviceCount: devIds.size,
    };
  }
  return { label: `${wdCount} workdesks`, selectedWorkdeskCount: wdCount, selectedDeviceCount: 1 };
}

/**
 * Native iOS bottom tray for hierarchical multi-select scope filtering:
 *   Device 1  [−]  1/2
 *     ├─ [✓] Workdesk 1
 *     └─ [ ] Workdesk 2
 *   Device 2  [✓]  2/2
 *     ├─ [✓] Workdesk 101
 *     └─ [✓] Workdesk 102
 *
 * Shared across both Tasks and Artifacts so selecting a scope once applies cleanly everywhere.
 */
export function ScopeBottomSheet({
  visible,
  mode,
  onClose,
}: {
  visible: boolean;
  mode: "tasks" | "artifacts";
  onClose: () => void;
}) {
  const { c, dark } = useTheme();
  const insets = useSafeAreaInsets();
  const devices = useLink((s) => s.devices);
  const hubScope = useLink((s) => s.hubScope);

  if (!visible) return null;

  const refreshSelected = () => {
    if (mode === "tasks") macLink().loadScopeTasks();
    else macLink().loadScopeArtifacts();
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View
          style={[
            styles.sheet,
            squircle(28),
            {
              backgroundColor: dark ? "#121215" : "#ffffff",
              borderColor: c.border,
              paddingBottom: Math.max(insets.bottom, 18),
            },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: c.textFaint }]} />

          {/* Header with Current / All presets + Done */}
          <View style={[styles.head, { borderBottomColor: c.borderSubtle }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: c.text }]}>Filter Scope</Text>
              <Text style={[styles.subtitle, { color: c.textMuted }]}>
                Choose devices &amp; workdesks to show
              </Text>
            </View>
            <View style={styles.presets}>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  macLink().setScopeCurrent();
                  refreshSelected();
                }}
                hitSlop={6}
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Text style={[styles.presetText, { color: c.textSecondary }]}>Current</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  macLink().setScopeAll();
                  refreshSelected();
                }}
                hitSlop={6}
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Text style={[styles.presetText, { color: c.textSecondary }]}>All</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  refreshSelected();
                  onClose();
                }}
                style={({ pressed }) => [
                  styles.doneBtn,
                  squircle(14),
                  { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <Text style={[styles.doneText, { color: c.accentForeground }]}>Done</Text>
              </Pressable>
            </View>
          </View>

          {/* Hierarchical Device -> Workdesk Tree */}
          <ScrollView
            style={styles.treeScroll}
            contentContainerStyle={styles.treeContent}
            showsVerticalScrollIndicator={false}
          >
            {devices.map((dev) => {
              const totalW = dev.workdesks.length;
              const onW = dev.workdesks.filter((w) => hubScope[scopeKey(dev.macId, w.workdeskId)]).length;
              const checkState: "on" | "part" | "off" =
                totalW > 0 && onW === totalW ? "on" : onW > 0 ? "part" : "off";

              return (
                <View key={dev.macId} style={styles.devGroup}>
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      macLink().toggleScopeDevice(dev.macId);
                      refreshSelected();
                    }}
                    style={({ pressed }) => [
                      styles.hostRow,
                      squircle(14),
                      {
                        backgroundColor: pressed
                          ? dark
                            ? "rgba(255,255,255,0.07)"
                            : "rgba(0,0,0,0.05)"
                          : "transparent",
                      },
                    ]}
                  >
                    <CheckboxBox state={checkState} />
                    <Laptop size={15} color={c.textSecondary} strokeWidth={1.85} />
                    <View style={styles.hostNameWrap}>
                      <Text style={[styles.hostName, { color: c.text }]} numberOfLines={1}>
                        {dev.displayName}
                      </Text>
                      {dev.channel === "dev" && (
                        <View style={[styles.devBadge, squircle(5), { backgroundColor: c.accentSoft }]}>
                          <Text style={[styles.devBadgeText, { color: c.textSecondary }]}>DEV</Text>
                        </View>
                      )}
                    </View>
                    <Text style={[styles.counter, { color: c.textMuted }]}>
                      {onW}/{totalW}
                    </Text>
                  </Pressable>

                  {dev.workdesks.length === 0 ? (
                    <Text style={[styles.emptyWd, { color: c.textMuted }]}>
                      {dev.online ? "No open workdesks" : "Device asleep"}
                    </Text>
                  ) : (
                    dev.workdesks.map((wd) => {
                      const checked = !!hubScope[scopeKey(dev.macId, wd.workdeskId)];
                      const count = mode === "tasks" ? wd.taskCounts.total : wd.artifactCount;
                      return (
                        <Pressable
                          key={wd.workdeskId}
                          onPress={() => {
                            void Haptics.selectionAsync();
                            macLink().toggleScopeWorkdesk(dev.macId, wd.workdeskId);
                            refreshSelected();
                          }}
                          style={({ pressed }) => [
                            styles.wdRow,
                            squircle(12),
                            {
                              backgroundColor: pressed
                                ? dark
                                  ? "rgba(255,255,255,0.06)"
                                  : "rgba(0,0,0,0.04)"
                                : "transparent",
                            },
                          ]}
                        >
                          <CheckboxBox state={checked ? "on" : "off"} />
                          <Text
                            style={[styles.wdName, { color: checked ? c.text : c.textSecondary }]}
                            numberOfLines={1}
                          >
                            {wd.name}
                          </Text>
                          <Text style={[styles.counter, { color: c.textMuted }]}>{count}</Text>
                        </Pressable>
                      );
                    })
                  )}
                </View>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

function CheckboxBox({ state }: { state: "on" | "part" | "off" }) {
  const { c } = useTheme();
  return (
    <View
      style={[
        styles.cb,
        squircle(6),
        state === "on"
          ? { backgroundColor: c.accent, borderColor: c.accent }
          : state === "part"
            ? { backgroundColor: c.accentSoft, borderColor: c.textSecondary }
            : { backgroundColor: "transparent", borderColor: c.border },
      ]}
    >
      {state === "on" && <Check size={12} color={c.accentForeground} strokeWidth={3} />}
      {state === "part" && <Minus size={12} color={c.text} strokeWidth={2.8} />}
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "flex-end",
    backgroundColor: "rgba(0,0,0,0.52)",
  },
  sheet: {
    paddingHorizontal: 18,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: "76%",
  },
  grabber: {
    width: 38,
    height: 4.5,
    borderRadius: 2.5,
    alignSelf: "center",
    opacity: 0.45,
    marginBottom: 10,
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: "700", letterSpacing: -0.25 },
  subtitle: { fontSize: 12, marginTop: 2 },
  presets: { flexDirection: "row", alignItems: "center", gap: 12 },
  presetText: { fontSize: 13, fontWeight: "600" },
  doneBtn: { paddingHorizontal: 13, paddingVertical: 6 },
  doneText: { fontSize: 12.5, fontWeight: "700" },
  treeScroll: { maxHeight: 380 },
  treeContent: { paddingTop: 10, paddingBottom: 8, gap: 10 },
  devGroup: { gap: 2 },
  hostRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 8,
    paddingVertical: 9,
  },
  hostNameWrap: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  hostName: { fontSize: 14.5, fontWeight: "700", letterSpacing: -0.15, flexShrink: 1 },
  devBadge: { paddingHorizontal: 5, paddingVertical: 1 },
  devBadgeText: { fontSize: 9, fontWeight: "800", letterSpacing: 0.4 },
  wdRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingLeft: 34,
    paddingRight: 8,
    paddingVertical: 8,
  },
  wdName: { flex: 1, fontSize: 14, fontWeight: "500" },
  emptyWd: { paddingLeft: 36, paddingVertical: 5, fontSize: 12 },
  counter: { fontSize: 12, fontWeight: "600", minWidth: 22, textAlign: "right" },
  cb: {
    width: 19,
    height: 19,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
});
