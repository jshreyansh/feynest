import { Cloud, ExternalLink, MessageSquare, SquareTerminal } from "lucide-react-native";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { isAllowedVendorCloudUrl, vendorCloudPageInfo } from "../../../../../shared/execution-target";
import type { MobileAgent, MobileThreadExecution } from "../../../../../shared/mobile-protocol";
import { describeMobileCloudExecution } from "../../chat/cloudExecutionModel";
import { macLink } from "../../link/app";
import { AgentLogo } from "../AgentLogo";
import { squircle } from "../Glass";
import { agentLabel, alpha, type, useTheme } from "../theme";
import { useOnWallpaper } from "../wallpaper";

/**
 * The calm screen for an agent running as a plain terminal on the Mac. The phone
 * can't read a terminal's turns, so nothing here spins or claims work it can't see:
 * it says where the agent lives and offers Chat mode when the agent supports it.
 *
 * `screen` is the slot for a read-only snapshot of the terminal's last rows, once
 * the Mac can send one. Until then the slot says so plainly.
 */
export function TerminalModeHero({
  agent,
  name,
  folderName,
  workdeskName,
  running,
  working,
  waiting = false,
  currentTool,
  canChat,
  macOnline,
  switching,
  screen,
  execution,
  onContinueInChat,
}: {
  agent: MobileAgent;
  name: string;
  folderName?: string;
  workdeskName?: string;
  /** The terminal is open on the Mac. */
  running: boolean;
  /** Only true when the Mac reports the turn honestly. */
  working: boolean;
  /** True when the terminal is awaiting human input on the Mac. */
  waiting?: boolean;
  /** Active foreground tool name when `working` is true. */
  currentTool?: string;
  canChat: boolean;
  macOnline: boolean;
  switching: boolean;
  /** Plain text rows of the terminal's screen, newest last. Null: the Mac doesn't send them. */
  screen?: readonly string[] | null;
  execution?: MobileThreadExecution | null;
  onContinueInChat: () => void;
}) {
  const { c } = useTheme();
  const onWallpaper = useOnWallpaper();
  const panel = onWallpaper ? alpha(c.bg, 0.72) : c.surface;
  const cloud = describeMobileCloudExecution(execution, { macOnline });
  const cloudPage = cloud?.provider ? vendorCloudPageInfo(cloud.provider, execution?.cloudUrl) : null;
  const openCloudPage = () => {
    if (!cloudPage || !isAllowedVendorCloudUrl(cloudPage.url)) return;
    void Linking.openURL(cloudPage.url).catch(() => {
      macLink().showNotice("Couldn't open that page in the browser.");
    });
  };
  const where = [cloud ? cloud.providerLabel : agentLabel(agent), folderName ?? workdeskName].filter(Boolean).join(" · ");
  const statusLine = cloud
    ? cloud.detailLine
    : !macOnline
      ? "Your Mac is away"
      : !running
        ? "Terminal closed on your Mac"
        : waiting
          ? "Waiting for input in terminal on your Mac"
          : working
            ? currentTool
              ? `Running ${currentTool} in terminal`
              : "Working in the terminal on your Mac"
            : "Open in the terminal on your Mac";

  return (
    <View style={styles.wrap} accessibilityRole="summary">
      <View style={[styles.card, squircle(26), { backgroundColor: panel, borderColor: c.borderSubtle }]}>
        <View style={[styles.logoWell, squircle(18), { backgroundColor: c.accentSoft }]}>
          <AgentLogo agent={agent} size={30} />
        </View>
        <View style={styles.titles}>
          <Text style={[styles.name, { color: c.text }]} numberOfLines={1}>
            {name}
          </Text>
          {!!where && (
            <Text style={[styles.where, { color: c.textMuted }]} numberOfLines={1}>
              {where}
            </Text>
          )}
        </View>

        <View
          style={[
            styles.statusRow,
            squircle(12),
            {
              backgroundColor: cloud
                ? cloud.stateTone === "warn"
                  ? c.amberSoft
                  : cloud.stateTone === "ok"
                    ? c.greenSoft
                    : c.accentSoft
                : macOnline && running && waiting
                  ? c.amberSoft
                  : macOnline && running && working
                    ? c.greenSoft
                    : c.accentSoft,
            },
          ]}
        >
          {cloud ? (
            <Cloud size={13} color={cloud.stateTone === "warn" ? c.amberInk : cloud.stateTone === "ok" ? c.greenInk : c.textSecondary} strokeWidth={2} />
          ) : macOnline && running && (waiting || working) ? (
            <View style={[styles.liveDot, { backgroundColor: waiting ? c.amber : c.green }]} />
          ) : (
            <SquareTerminal size={13} color={c.textSecondary} strokeWidth={2} />
          )}
          <Text
            style={[
              styles.statusText,
              {
                color: cloud
                  ? cloud.stateTone === "warn"
                    ? c.amberInk
                    : cloud.stateTone === "ok"
                      ? c.greenInk
                      : cloud.stateTone === "err"
                        ? c.red
                        : c.textSecondary
                  : macOnline && running && waiting
                    ? c.amberInk
                    : macOnline && running && working
                      ? c.greenInk
                      : c.textSecondary,
              },
            ]}
            numberOfLines={1}
          >
            {statusLine}
          </Text>
        </View>

        {/* Read-only screen snapshot slot */}
        <View style={[styles.screen, squircle(14), { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]}>
          {screen && screen.length > 0 ? (
            <Text style={[styles.screenText, { color: c.text }]} selectable numberOfLines={40}>
              {screen.join("\n")}
            </Text>
          ) : cloud ? (
            <Text style={[styles.screenEmpty, { color: c.textMuted }]}>
              {execution?.reason ??
                `Runs in ${cloud.providerLabel}. ${cloud.confirmedLabel}. Live replies aren't streamed into this chat.`}
            </Text>
          ) : (
            <Text style={[styles.screenEmpty, { color: c.textMuted }]}>
              {canChat
                ? "Terminal turns stay on your Mac. Continue in Chat to read its replies and answer from iPhone."
                : "This terminal can only be driven on your Mac."}
            </Text>
          )}
        </View>

        {cloud && cloudPage && isAllowedVendorCloudUrl(cloudPage.url) && (
          <Pressable
            onPress={openCloudPage}
            style={({ pressed }) => [
              styles.cta,
              squircle(15),
              { backgroundColor: c.accent, opacity: pressed ? 0.82 : 1 },
            ]}
            accessibilityRole="link"
            accessibilityLabel={cloudPage.label}
          >
            <ExternalLink size={15} color={c.accentForeground} />
            <Text style={[styles.ctaText, { color: c.accentForeground }]}>
              {cloudPage.label}
            </Text>
          </Pressable>
        )}

        {canChat && !cloud && (
          <Pressable
            onPress={onContinueInChat}
            disabled={!macOnline || switching}
            style={({ pressed }) => [
              styles.cta,
              squircle(15),
              { backgroundColor: macOnline ? c.accent : c.surfaceHover, opacity: pressed ? 0.82 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel="Continue in Chat mode"
            accessibilityState={{ disabled: !macOnline || switching, busy: switching }}
          >
            {switching ? (
              <ActivityIndicator size="small" color={c.accentForeground} />
            ) : (
              <>
                <MessageSquare size={15} color={macOnline ? c.accentForeground : c.textMuted} />
                <Text style={[styles.ctaText, { color: macOnline ? c.accentForeground : c.textMuted }]}>
                  Continue in Chat
                </Text>
              </>
            )}
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, justifyContent: "center", paddingHorizontal: 20 },
  card: {
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  logoWell: { width: 60, height: 60, alignItems: "center", justifyContent: "center" },
  titles: { alignItems: "center", gap: 3, maxWidth: "100%" },
  name: { fontSize: 19, fontWeight: "700", letterSpacing: -0.4 },
  where: { fontSize: 13.5, fontWeight: "500" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, paddingVertical: 5 },
  liveDot: { width: 7, height: 7, borderRadius: 3.5 },
  statusText: { fontSize: 12.5, fontWeight: "600" },
  screen: {
    alignSelf: "stretch",
    minHeight: 76,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
  },
  screenText: { fontFamily: type.mono, fontSize: 11.5, lineHeight: 16 },
  screenEmpty: { fontSize: 13.5, lineHeight: 19, textAlign: "center" },
  cta: {
    alignSelf: "stretch",
    height: 46,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  ctaText: { fontSize: 15, fontWeight: "600", letterSpacing: -0.2 },
});
