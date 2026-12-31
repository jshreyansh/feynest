import * as Application from "expo-application";
import * as Haptics from "expo-haptics";
import { router, type Href } from "expo-router";
import { BarChart3, Check, ChevronRight, Compass, ExternalLink, Laptop, RefreshCw, ShieldCheck, X, Image, Globe, Download } from "lucide-react-native";
import { useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { macLink, useLink } from "../link/app";
import { squircle } from "../ui/Glass";
import { type, useTheme } from "../ui/theme";
import { useConciergeStatus } from "../ui/voice/GlassesSettings";
import { LiveCompanion } from "../ui/voice/LiveCompanion";
import { useGlassesConfig } from "../voice/glassesConfig";
import { useWallpaper } from "../ui/wallpaper";
import { Image as ExpoImage } from "expo-image";
import { checkForUpdateNow, restartToApplyUpdate, runningUpdate, useUpdatesState } from "../updates";
export default function SettingsScreen() {
  const {
    c
  } = useTheme();
  const insets = useSafeAreaInsets();
  const devices = useLink(s => s.devices);
  const activeDevice = useLink(s => s.activeDevice);
  const macOnline = useLink(s => s.macOnline);
  const demoMode = useLink(s => !!s.demoMode);
  const update = runningUpdate();
  const updatesState = useUpdatesState();
  const conciergeStatus = useConciergeStatus();
  const {
    companionName
  } = useGlassesConfig();
  const [showBuildDetails, setShowBuildDetails] = useState(false);
  const versionTaps = useRef(0);
  const wallpaper = useWallpaper();
  const onTapVersion = () => {
    versionTaps.current += 1;
    if (versionTaps.current >= 5) {
      versionTaps.current = 0;
      void Haptics.selectionAsync();
      setShowBuildDetails(v => !v);
    }
  };
  const exitDemoAndPair = () => {
    void Haptics.selectionAsync();
    macLink().exitDemoMode();
    router.replace("/pair");
  };
  const openDevices = () => {
    void Haptics.selectionAsync();
    router.back();
    setTimeout(() => macLink().openDevicesSheet(), 180);
  };
  const busyChecking = updatesState.phase === "checking" || updatesState.phase === "downloading";
  const otaLabel = update.shortId ? `OTA #${update.otaNumber} · ${update.shortId}` : __DEV__ ? `OTA #${update.otaNumber} · Dev` : update.embedded ? `OTA #${update.otaNumber} · Build` : `OTA #${update.otaNumber}`;
  const publishedLabel = update.createdAt ? update.createdAt.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  }) : update.otaDate;
  const statusHint = updatesState.phase === "checking" ? "Checking for updates..." : updatesState.phase === "downloading" ? "Downloading update..." : updatesState.ready ? "Update downloaded — tap Restart to apply" : updatesState.phase === "up-to-date" ? "You're up to date" : updatesState.phase === "dev" ? "Running in local dev mode" : updatesState.phase === "error" ? updatesState.error ?? "Couldn't check for updates" : null;
  const versionText = `${Application.nativeApplicationVersion ?? "1.0.0"} (${Application.nativeBuildVersion ?? "1"})`;
  const diagnosticsRows: Array<[string, string]> = [["Build", otaLabel], ["Channel", update.channel || (__DEV__ ? "development" : "release")], ["Updated", publishedLabel]];
  return <View style={[styles.screen, {
    backgroundColor: c.bg,
    paddingTop: insets.top + 12
  }]}>

    <View style={styles.head}>

      <Text style={[styles.title, {
        color: c.text
      }]}>Settings</Text>

      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        accessibilityLabel="Close settings"
        style={[styles.closeBtn, {
          backgroundColor: c.accentSoft,
          borderRadius: 22
        }]}>
        <X size={18} color={c.text} />
      </Pressable>
    </View>

    <ScrollView contentContainerStyle={{
      gap: 18,
      paddingBottom: insets.bottom + 28
    }} showsVerticalScrollIndicator={false}>

      {updatesState.ready && <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>
        <View style={styles.macRow}>
          <View style={[styles.macIcon, {
            backgroundColor: c.accentSoft
          }]}>
            <Download size={20} color={c.text} />
          </View>
          <View style={{
            flex: 1
          }}>
            <Text style={[styles.value, {
              color: c.text
            }]}>Update ready</Text>
            <Text style={[styles.meta, {
              color: c.textSecondary
            }]}>Restart to use it</Text>
          </View>
          <Pressable
            onPress={() => void restartToApplyUpdate()}
            accessibilityRole="button"
            accessibilityLabel="Restart to apply update"
            style={[styles.restart, {
              backgroundColor: c.accent
            }]}>
            <Text style={{
              color: c.accentForeground,
              fontWeight: "600"
            }}>Restart</Text>
          </Pressable>
        </View>
      </View>}

      {demoMode && <View style={[styles.group, {
        backgroundColor: c.surface,
        paddingVertical: 14,
        gap: 10
      }]}>
        <Text style={[styles.value, {
          color: c.text
        }]}>Exploring Sample Workdesk</Text>
        <Text style={[styles.meta, {
          color: c.textSecondary
        }]}>Pair Feynest on your Mac to connect your real agents.</Text>
        <Pressable
          onPress={exitDemoAndPair}
          accessibilityRole="button"
          style={[styles.primaryActionBtn, {
            backgroundColor: c.accent,
            borderRadius: 14
          }]}>
          <Text style={{
            color: c.accentForeground
          }}>Connect Your Mac</Text>
        </Pressable>
      </View>}

      <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>

        <NativeRow
          icon={<Laptop size={23} color={c.text} />}
          label={activeDevice?.displayName ?? "Paired devices"}
          detail={!activeDevice ? "Scan a QR code from Feynest on your Mac" : `${macOnline ? "Online" : "Away"}, ${devices.length} ${devices.length === 1 ? "device" : "devices"} paired`}
          onPress={openDevices}
          prominent />
      </View>

      <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>

        <NativeRow
          icon={<BarChart3 size={18} color={c.text} />}
          label="Usage"
          value={devices.length > 1 ? `${devices.length} devices` : undefined}
          onPress={() => router.push("/usage" as Href)} />

        <NativeRow
          icon={<LiveCompanion size={26} />}
          label={companionName}
          value={conciergeStatus}
          onPress={() => router.push("/concierge" as Href)}
          separator />

        <NativeRow
          icon={<Image size={18} color={c.text} />}
          label="Chat wallpaper"
          trailing={wallpaper.uri ? <ExpoImage source={{
            uri: wallpaper.uri
          }} style={{
            width: 34,
            height: 24,
            borderRadius: 7
          }} /> : undefined}
          onPress={() => router.push("/wallpaper" as Href)}
          separator />
      </View>

      <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>

        <NativeRow
          icon={<Compass size={18} color={c.text} />}
          label="Live tour"
          onPress={() => router.push("/pair?tour=1" as Href)} />

        <NativeRow
          icon={<ShieldCheck size={18} color={c.text} />}
          label="Privacy policy"
          onPress={() => void Linking.openURL("https://feynest.si/privacy")}
          external
          separator />

        <NativeRow
          icon={<Globe size={18} color={c.text} />}
          label="Support and website"
          onPress={() => void Linking.openURL("https://feynest.si")}
          external
          separator />
      </View>

      <View style={[styles.group, {
        backgroundColor: c.surface
      }]}>

        <Pressable
          onPress={onTapVersion}
          style={[styles.row, {
            minHeight: 52
          }]}
          accessibilityRole="button"
          accessibilityLabel={`Version ${versionText}`}>
          <Text style={[styles.value, {
            color: c.text
          }]}>Version</Text>
          <Text style={[styles.meta, {
            color: c.textSecondary
          }]}>{versionText}</Text>
        </Pressable>

        {showBuildDetails && <>

          {diagnosticsRows.map(([k, v]) => <View key={k}>

            <View style={[styles.sep, {
              backgroundColor: c.borderSubtle,
              marginBottom: 10
            }]} />

            <View style={styles.row}>

              <Text style={[styles.value, {
                color: c.text
              }]}>{k}</Text>

              <Text style={[styles.meta, {
                color: c.textSecondary
              }]} numberOfLines={1}>
                {v}
              </Text>
            </View>
          </View>)}

          <View style={[styles.sep, {
            backgroundColor: c.borderSubtle
          }]} />

          <Pressable
            onPress={() => {
              void Haptics.selectionAsync();
              void checkForUpdateNow();
            }}
            disabled={busyChecking}
            style={({
              pressed
            }) => [styles.checkBtn, squircle(14), {
              backgroundColor: c.surface,
              borderColor: c.borderSubtle,
              opacity: busyChecking ? 0.7 : pressed ? 0.78 : 1
            }]}
            accessibilityRole="button"
            accessibilityLabel="Check for updates">

            {busyChecking ? <ActivityIndicator size="small" color={c.textSecondary} /> : updatesState.phase === "up-to-date" ? <Check
              size={15}
              color={c.green}
              strokeWidth={2.4} /> : <RefreshCw
              size={15}
              color={c.text}
              strokeWidth={2} />}

            <Text style={[styles.checkBtnText, {
              color: c.text
            }]}>
              {updatesState.phase === "checking" ? "Checking..." : updatesState.phase === "downloading" ? "Downloading..." : "Check for updates"}
            </Text>
          </Pressable>

          {statusHint && <Text style={[styles.statusHint, {
            color: updatesState.phase === "error" ? c.red : updatesState.ready || updatesState.phase === "up-to-date" ? c.green : c.textMuted
          }]}>
            {statusHint}
          </Text>}

          {update.updateId && <>
            <View style={[styles.sep, {
              backgroundColor: c.borderSubtle
            }]} />
            <Text style={[styles.mono, {
              color: c.textMuted
            }]} selectable>
              ID: {update.updateId}
            </Text>
          </>}
        </>}
      </View>

      <Text style={[styles.foot, {
        color: c.textSecondary,
        paddingHorizontal: 16
      }]}>Permissions you allow from this iPhone apply once. Always-allow rules and secret answers stay on your Mac.</Text>
    </ScrollView>
  </View>;
}
function NativeRow({
  icon,
  label,
  value,
  detail,
  trailing,
  onPress,
  separator = false,
  external = false,
  prominent = false
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  detail?: string;
  trailing?: ReactNode;
  onPress: () => void;
  separator?: boolean;
  external?: boolean;
  prominent?: boolean;
}) {
  const {
    c
  } = useTheme();
  return <Pressable
    onPress={onPress}
    accessibilityRole={external ? "link" : "button"}
    accessibilityLabel={[label, value, detail].filter(Boolean).join(", ")}
    style={({
      pressed
    }) => [{
      minHeight: prominent ? 78 : 52,
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      opacity: pressed ? 0.65 : 1
    }]}>

    {separator && <View style={{
      position: "absolute",
      top: 0,
      left: 44,
      right: 0,
      height: StyleSheet.hairlineWidth,
      backgroundColor: c.borderSubtle
    }} />}

    <View style={{
      width: prominent ? 50 : 30,
      height: prominent ? 50 : 30,
      borderRadius: prominent ? 15 : 9,
      backgroundColor: c.accentSoft,
      justifyContent: "center",
      alignItems: "center"
    }}>
      {icon}
    </View>

    <View style={{
      flex: 1,
      gap: 3
    }}>
      <Text style={{
        color: c.text,
        fontSize: prominent ? 20 : 17,
        fontWeight: prominent ? "600" : "400"
      }}>{label}</Text>
      {detail && <Text style={{
        color: c.textSecondary,
        fontSize: 14
      }}>{detail}</Text>}
    </View>

    {value && <Text numberOfLines={1} style={{
      color: c.textSecondary,
      fontSize: 14,
      maxWidth: "34%"
    }}>{value}</Text>}
    {trailing}
    {external ? <ExternalLink size={15} color={c.textSecondary} /> : <ChevronRight size={15} color={c.textSecondary} />}
  </Pressable>;
}
const styles = StyleSheet.create({
  restart: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20
  },
  screen: {
    flex: 1,
    paddingHorizontal: 16
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 18,
    paddingHorizontal: 2
  },
  title: {
    fontSize: 33,
    fontWeight: "700",
    letterSpacing: -0.4
  },
  closeBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  group: {
    paddingHorizontal: 16,
    borderRadius: 26,
    borderCurve: "continuous",
    overflow: "hidden"
  },
  macRow: {
    minHeight: 64,
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  macIcon: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center"
  },
  sep: {
    height: StyleSheet.hairlineWidth
  },
  value: {
    fontSize: type.body
  },
  meta: {
    fontSize: type.small,
    flexShrink: 1
  },
  mono: {
    fontFamily: type.mono,
    fontSize: 11
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 12
  },
  primaryActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12
  },
  checkBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 11,
    borderWidth: StyleSheet.hairlineWidth
  },
  checkBtnText: {
    fontSize: 14,
    fontWeight: "600"
  },
  statusHint: {
    fontSize: 12,
    textAlign: "center"
  },
  foot: {
    fontSize: type.caption,
    lineHeight: 17
  }
});
