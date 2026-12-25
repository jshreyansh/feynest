import * as Haptics from "expo-haptics";
import { Check, ChevronRight, CircleHelp, Pencil, ShieldCheck, type LucideIcon } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { clearAvatarCache, isAvatarCached, isNativeAvatarAvailable } from "../../../modules/feynest-avatar";
import { useLink } from "../../link/app";
import { COMPANION_MODELS, hubOf, presenceLine, type CompanionCharacter, type Hub } from "../../voice/companion";
import { setGlasses, useGlassesConfig } from "../../voice/glassesConfig";
import { glassesSession, useGlasses } from "../../voice/glassesSession";
import { buildWorldRadar } from "../../voice/signalPool";
import type { VoiceView } from "../../voice/tools";
import { circle, GlassSurface, squircle } from "../Glass";
import { type, useTheme } from "../theme";
import { AvatarPicker, NameField } from "./CompanionPicker";
import { CompanionPortrait } from "./CompanionPortrait";

const PORTRAIT = 96;

function useHub(): Hub {
  const devices = useLink((s) => s.devices);
  const activeDeviceId = useLink((s) => s.activeDeviceId);
  const chats = useLink((s) => s.chats);
  return useMemo(() => hubOf(buildWorldRadar({ devices, activeDeviceId, chats })), [devices, activeDeviceId, chats]);
}

const anySaved = (): boolean => (Object.keys(COMPANION_MODELS) as CompanionCharacter[]).some((id) => isAvatarCached(id, COMPANION_MODELS[id].sha256));

/** The space the 3D models take on this phone, and a way to have it back. */
function SavedModels() {
  const { c } = useTheme();
  const [saved, setSaved] = useState(anySaved);
  const clear = () => {
    void Haptics.selectionAsync();
    // Whatever happened, the line says what's on the phone now.
    void clearAvatarCache()
      .catch(() => {})
      .then(() => setSaved(anySaved()));
  };
  if (!saved) return null;
  return (
    <View style={styles.saved}>
      <Text style={[styles.meta, { color: c.textMuted }]}>3D model saved on device · </Text>
      <Pressable onPress={clear} hitSlop={14} accessibilityRole="button" accessibilityLabel="Clear the saved 3D model" accessibilityHint="It downloads again the next time you open the conversation">
        <Text style={[styles.meta, { color: c.text, fontWeight: "600" }]}>Clear</Text>
      </Pressable>
    </View>
  );
}

function Hero({ hub }: { hub: Hub }) {
  const { c } = useTheme();
  const { companionName, companionAvatar } = useGlassesConfig();
  const live = useGlasses((v) => v.live);
  // The name as it's typed while editing; null when not.
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  return (
    <View style={styles.hero}>
      <View style={styles.portrait}>
        <CompanionPortrait choice={companionAvatar} size={PORTRAIT} live />
        <Pressable
          onPress={() => {
            void Haptics.selectionAsync();
            setDraft(editing ? null : companionName);
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={editing ? "Done" : "Rename"}
          accessibilityState={{ expanded: editing }}
          style={({ pressed }) => [styles.edit, circle(30), { backgroundColor: c.surfaceElevated, borderColor: c.border, transform: [{ scale: pressed ? 0.92 : 1 }] }]}
        >
          {editing ? <Check size={14} color={c.text} /> : <Pencil size={13} color={c.text} />}
        </Pressable>
      </View>
      <View style={styles.who}>
        {editing ? (
          <View style={styles.rename}>
            <NameField
              value={draft}
              onChange={(next) => {
                setDraft(next);
                // Kept as it's typed, so leaving the page can't lose it.
                setGlasses({ companionName: next, setupDone: true });
              }}
              autoFocus
              center
              c={c}
            />
            {isNativeAvatarAvailable() && <SavedModels />}
          </View>
        ) : (
          <Text style={[styles.name, { color: c.text }]} numberOfLines={1} accessibilityRole="header">
            {companionName}
          </Text>
        )}
        <View style={styles.presence}>
          <View style={[circle(7), { backgroundColor: hub.online ? c.green : c.textMuted }]} />
          <Text style={[styles.meta, { color: c.textSecondary }]}>{presenceLine(hub)}</Text>
        </View>
      </View>
      {/* Always here: another companion is one tap away. An older build has nobody to choose between. */}
      {isNativeAvatarAvailable() && (
        <View style={styles.choose}>
          <AvatarPicker value={companionAvatar} onChange={(next) => setGlasses({ companionAvatar: next })} c={c} />
        </View>
      )}
      <Pressable
        onPress={() => {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          glassesSession().talk();
        }}
        accessibilityRole="button"
        accessibilityLabel={live ? `Open the conversation with ${companionName}` : `Talk to ${companionName}`}
        style={({ pressed }) => [styles.talk, squircle(20), { backgroundColor: c.accent, transform: [{ scale: pressed ? 0.97 : 1 }] }]}
      >
        <Text style={[styles.talkText, { color: c.accentForeground }]}>{live ? "Open" : "Talk"}</Text>
      </Pressable>
    </View>
  );
}

function Card({ title, count, children }: { title: string; count: number; children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.cardHead}>
        <Text style={[styles.section, { color: c.textMuted }]} accessibilityRole="header">
          {title}
        </Text>
        <Text style={[styles.section, { color: c.textSecondary }]}>{count}</Text>
      </View>
      <GlassSurface radius={20} style={styles.card}>
        {children}
      </GlassSurface>
    </View>
  );
}

function Row({ icon: Icon, title, line, where, to }: { icon: LucideIcon; title: string; line: string; where: string; to: VoiceView }) {
  const { c } = useTheme();
  return (
    <Pressable
      onPress={() => {
        void Haptics.selectionAsync();
        glassesSession().showOnPhone(to);
      }}
      accessibilityRole="button"
      accessibilityLabel={[title, line, where].join(". ")}
      accessibilityHint="Opens the thread"
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.7 : 1 }]}
    >
      <View style={styles.lead}>
        <Icon size={16} color={c.amber} />
      </View>
      <View style={styles.rowText}>
        <Text style={[styles.rowTitle, { color: c.text }]} numberOfLines={1}>
          {title}
        </Text>
        <Text style={[styles.meta, { color: c.textSecondary }]} numberOfLines={2}>
          {line}
        </Text>
        <Text style={[styles.meta, { color: c.textMuted }]} numberOfLines={1}>
          {where}
        </Text>
      </View>
      <ChevronRight size={16} color={c.textMuted} />
    </Pressable>
  );
}

/** "and 4 more": the count is never cut without saying so. */
function More({ total, shown }: { total: number; shown: number }) {
  const { c } = useTheme();
  if (total <= shown) return null;
  return <Text style={[styles.more, { color: c.textMuted }]}>and {total - shown} more</Text>;
}

const SETTLE = { voice: "", face_id: " · Needs Face ID", mac: " · Answer on your Mac" } as const;

/** Your companion's page: who it is, and what needs you on any Mac. */
export function CompanionHub() {
  const hub = useHub();
  const { asks } = hub;
  return (
    <View style={{ gap: 20 }}>
      <Hero hub={hub} />

      {asks.total > 0 && (
        <Card title="Needs you" count={asks.total}>
          {asks.top.map((a) => (
            <Row
              key={a.key}
              icon={a.kind === "approval" ? ShieldCheck : CircleHelp}
              title={a.name}
              line={a.text}
              where={`${a.where}${SETTLE[a.settle]}`}
              to={{ macId: a.macId, terminalId: a.terminalId, ...(a.workdeskId ? { workdeskId: a.workdeskId } : {}) }}
            />
          ))}
          <More total={asks.total} shown={asks.top.length} />
        </Card>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: 12, paddingTop: 14 },
  portrait: { width: PORTRAIT, height: PORTRAIT, marginBottom: 8 },
  edit: { position: "absolute", right: -5, bottom: -5, width: 30, height: 30, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  who: { alignItems: "center", gap: 4, maxWidth: "100%" },
  name: { fontSize: 24, fontWeight: "600", letterSpacing: -0.5 },
  presence: { flexDirection: "row", alignItems: "center", gap: 6 },
  talk: { height: 40, minWidth: 112, paddingHorizontal: 24, alignItems: "center", justifyContent: "center" },
  talkText: { fontSize: type.small, fontWeight: "600" },
  rename: { width: 240, maxWidth: "100%", gap: 10, paddingBottom: 4 },
  choose: { width: "100%", maxWidth: 380, paddingVertical: 4 },
  saved: { flexDirection: "row", justifyContent: "center" },
  cardHead: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 4 },
  section: { fontSize: type.micro, fontWeight: "600", textTransform: "uppercase", letterSpacing: 0.7 },
  card: { paddingHorizontal: 14, paddingVertical: 6 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 48, paddingVertical: 8 },
  lead: { width: 18, alignItems: "center", alignSelf: "flex-start", height: 19, justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontSize: type.small, fontWeight: "600" },
  meta: { fontSize: type.caption, lineHeight: 17 },
  more: { fontSize: type.caption, paddingLeft: 28, paddingBottom: 8 },
});
