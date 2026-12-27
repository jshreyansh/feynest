import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { ArrowUp, Camera, CornerUpLeft, Glasses, Image as ImageIcon, ImagePlus, ListChecks, ListEnd, MessageSquarePlus, Mic, Plus, Square, X } from "lucide-react-native";
import { useEffect, useImperativeHandle, useRef, useState, type ComponentRef, type Ref } from "react";
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOBILE_LIMITS, type MobileLinkPartnerStatus } from "../../../../../shared/mobile-protocol";
import { pickPhotos, shrinkPhoto } from "../../chat/photos";
import { withQuote } from "../../chat/quote";
import type { OutPicture } from "../../link/macLink";
import { glassesSetUp, glassesVision, useGlassesState, visionErrorWords } from "../../voice/glassesVision";
import { BAR_HEIGHT } from "../FloatingBottomNav";
import { GlassSurface, squircle } from "../Glass";
import { Pulse } from "../Pulse";
import { stripMarkdown, type, useTheme } from "../theme";
import { useDictation } from "../useDictation";
import { AttachmentStage } from "./AttachmentStage";
import type { CameraShot, ShotResult } from "./CameraDrawer";

const FULL_NOTICE = `You can send up to ${MOBILE_LIMITS.attachmentsPerMessage} photos with one message.`;
const LINE = 21;
const MAX_LINES = 5;
/** Inset of the controls inside the pill, so their circles sit concentric with its corners. */
const PAD = 7;
const CONTROL = BAR_HEIGHT - PAD * 2;
/** Space between the photo preview and the composer pill. */
const STAGE_GAP = 8;

/** A workdesk whose manager this one can write to, or could once it is linked. */
export interface ComposerManager {
  hostId: string;
  workdeskId: string;
  name: string;
  /** The Mac it lives on, when that is another one. */
  hostName?: string;
  status: MobileLinkPartnerStatus;
  linked: boolean;
  /** Linked, but the rules only let the partner start. */
  canStart: boolean;
}

const STATUS_WORDS: Record<MobileLinkPartnerStatus, string> = { online: "Online", asleep: "Asleep", offline: "Offline" };
const EMPTY_MANAGERS: readonly ComposerManager[] = [];
const MENTION_END = /^(?:$|[\s,:;.!?])/;

/** `@Website`, or `@Website (Mac mini)` when two linked workdesks share the name. */
function mentionOf(manager: ComposerManager, managers: readonly ComposerManager[]): string {
  const same = managers.filter((m) => m.linked && m.name.toLowerCase() === manager.name.toLowerCase());
  return same.length > 1 ? `@${manager.name} (${manager.hostName ?? "This Mac"})` : `@${manager.name}`;
}

/** The linked manager a message opens by addressing, and the words meant for it. */
export function addressedManager(
  text: string,
  managers: readonly ComposerManager[],
): { manager: ComposerManager; body: string } | null {
  const words = text.trimStart();
  if (!words.startsWith("@")) return null;
  let best: { manager: ComposerManager; mention: string } | null = null;
  for (const manager of managers) {
    if (!manager.linked) continue;
    const mention = mentionOf(manager, managers);
    if (words.slice(0, mention.length).toLowerCase() !== mention.toLowerCase()) continue;
    if (!MENTION_END.test(words.slice(mention.length))) continue;
    // "Website Admin" wins over "Website".
    if (!best || mention.length > best.mention.length) best = { manager, mention };
  }
  if (!best) return null;
  return { manager: best.manager, body: words.slice(best.mention.length).replace(/^[\s,:;]+/, "").trimEnd() };
}

interface Draft {
  text: string;
  pictures: OutPicture[];
  quote: string | null;
}

/** What the chat screen can ask of the composer: the camera drawer adds its shots here. */
export interface ComposerHandle {
  /** Photos the message can still take. */
  room: () => number;
  /** Shrink a photo from the in-app camera into the shared budget and attach it. */
  addPhoto: (shot: CameraShot) => Promise<ShotResult>;
  /** Open the native Photos picker (Search, Recents, Albums, multi-select). */
  openLibrary: () => void;
  /** Collapse the expanded attachment preview stage, if open. */
  closePreview: () => void;
}

/** Unsent words stay with the agent they were written for while you look at another one. */
const drafts = new Map<string, Draft>();

/**
 * Sleek single-row Apple Liquid Glass composer inspired by Claude Duet iOS:
 * - One-line pill at rest (`+` · `Message <name>` · Mic / Send / Stop orb).
 * - Smoothly grows up to 5 lines for multiline input.
 * - A reply shows as a one-line chip above the text; it joins the message only on Send.
 * - Expands into an unmistakable Voice Mode bar (`● Listening · × Cancel` + `■ Stop voice`)
 *   when dictating so exiting voice never requires guessing.
 */
export function Composer({
  draftKey,
  running,
  disabled,
  placeholder,
  compact = false,
  onSend,
  canSendAfter = false,
  onStop,
  onNotice,
  onFocusChange,
  onNewTask,
  onNewAgent,
  managers = EMPTY_MANAGERS,
  onLinkManager,
  draftQuote,
  devPreviewListening = false,
  onOpenCamera,
  previewRoom,
  onPreviewChange,
  ref,
}: {
  /** The thread this composer writes to. Give the component the same `key`. */
  draftKey: string;
  running: boolean;
  disabled?: boolean;
  placeholder: string;
  /** Sharing its row with the collapsed nav circle: shorter placeholder. */
  compact?: boolean;
  onSend: (text: string, pictures: OutPicture[], when?: "after") => boolean;
  /** Sending now goes into the running turn; this also offers sending when it's over. */
  canSendAfter?: boolean;
  onStop: () => void;
  onNotice: (words: string) => void;
  onFocusChange?: (focused: boolean) => void;
  onNewTask?: () => void;
  onNewAgent?: () => void;
  /** Linked workdesks first, then the ones not linked yet. */
  managers?: readonly ComposerManager[];
  /** Tapping one that is not linked: open where it can be. */
  onLinkManager?: (manager: ComposerManager) => void;
  draftQuote?: { id: number; text: string; immediate?: boolean } | null;
  /** __DEV__-only preview flag for Simulator visual QA of active voice mode. */
  devPreviewListening?: boolean;
  /** Opens the in-app camera drawer; without it, Camera uses the system camera. */
  onOpenCamera?: () => void;
  /** Height between the header and the composer's bottom, for the photo preview. */
  previewRoom?: number;
  onPreviewChange?: (open: boolean) => void;
  ref?: Ref<ComposerHandle>;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const [text, setText] = useState(
    __DEV__ && devPreviewListening
      ? "Can you check the latest TestFlight build and push the OTA"
      : (drafts.get(draftKey)?.text ?? ""),
  );
  const [pictures, setPictures] = useState<OutPicture[]>(() => drafts.get(draftKey)?.pictures ?? []);
  const [quote, setQuote] = useState<string | null>(() => drafts.get(draftKey)?.quote ?? null);
  const [busy, setBusy] = useState(false);
  const glasses = useGlassesState();
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [menuAt, setMenuAt] = useState({ left: 16, bottom: 0 });
  const [previewListening, setPreviewListening] = useState(__DEV__ && devPreviewListening);
  /** The attached photo opened large above the composer, if any. */
  const [viewing, setViewing] = useState<number | null>(null);
  const [pillHeight, setPillHeight] = useState(BAR_HEIGHT);
  const picturesRef = useRef(pictures);
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  const attachRef = useRef<ComponentRef<typeof View> | null>(null);
  const before = useRef("");
  const lastQuoteId = useRef<number | null>(null);
  const dictation = useDictation((heard) => {
    const lead = before.current;
    setText(lead ? `${lead}${/\s$/.test(lead) ? "" : " "}${heard}` : heard);
  });

  useEffect(() => {
    if (text || pictures.length || quote) drafts.set(draftKey, { text, pictures, quote });
    else drafts.delete(draftKey);
  }, [draftKey, text, pictures, quote]);

  useEffect(() => {
    if (!draftQuote || draftQuote.id === lastQuoteId.current) return;
    lastQuoteId.current = draftQuote.id;
    setQuote(draftQuote.text);
    // Swipe-to-quote has no modal to dismiss, so focus immediately; focus overlay waits for modal exit.
    const t = setTimeout(() => inputRef.current?.focus(), draftQuote.immediate ? 40 : 320);
    return () => clearTimeout(t);
  }, [draftQuote]);

  useEffect(() => {
    picturesRef.current = pictures;
    // A photo removed from under the preview: show its neighbour, or close.
    setViewing((v) => (v === null ? null : pictures.length === 0 ? null : Math.min(v, pictures.length - 1)));
  }, [pictures]);

  const previewOpen = viewing !== null;
  useEffect(() => {
    onPreviewChange?.(previewOpen);
  }, [previewOpen, onPreviewChange]);

  useEffect(() => {
    if (dictation.error) onNotice(dictation.error);
  }, [dictation.error, onNotice]);

  useEffect(() => {
    if (__DEV__) {
      setPreviewListening(devPreviewListening);
      if (devPreviewListening) setText("Can you check the latest TestFlight build and push the OTA");
    }
  }, [devPreviewListening]);

  const listening = dictation.listening || (__DEV__ && previewListening);
  const canSend = !disabled && (text.trim().length > 0 || pictures.length > 0);

  const send = (when?: "after") => {
    if (!canSend) return;
    if (dictation.listening) dictation.stop();
    if (__DEV__ && previewListening) setPreviewListening(false);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (onSend(withQuote(quote, text, MOBILE_LIMITS.maxTextChars), pictures, when)) {
      setText("");
      setPictures([]);
      setQuote(null);
      setViewing(null);
    }
  };

  const addressed = addressedManager(text, managers);

  const pickManager = (manager: ComposerManager) => {
    void Haptics.selectionAsync();
    setAttachMenuOpen(false);
    if (!manager.linked) {
      // One Modal has to be gone before iOS will show the next.
      setTimeout(() => onLinkManager?.(manager), 320);
      return;
    }
    // Swap the name when one is already there, and keep the words after it.
    setText((now) => `${mentionOf(manager, managers)} ${addressedManager(now, managers)?.body ?? now.trimStart()}`);
    setTimeout(() => inputRef.current?.focus(), 320);
  };

  const add = async (from: "library" | "camera") => {
    setBusy(true);
    try {
      const current = picturesRef.current;
      const used = current.reduce((n, p) => n + p.attachment.data.length, 0);
      const got = await pickPhotos(from, MOBILE_LIMITS.attachmentsPerMessage - current.length, MOBILE_LIMITS.attachmentChars - used);
      if ("denied" in got) {
        onNotice("Feynest needs the camera for that. You can turn it on in Settings.");
        return;
      }
      if (got.pictures.length) setPictures((p) => [...p, ...got.pictures].slice(0, MOBILE_LIMITS.attachmentsPerMessage));
      if (got.skipped) onNotice(got.skipped === 1 ? "One photo was too big to send, so I left it out." : `${got.skipped} photos were too big to send, so I left them out.`);
    } finally {
      setBusy(false);
    }
  };

  const attach = () => {
    void Haptics.selectionAsync();
    const open = () => {
      const show = (left: number, y: number) => {
        setMenuAt({ left: Math.max(12, left), bottom: windowHeight - y + 12 });
        setAttachMenuOpen(true);
      };
      if (attachRef.current) attachRef.current.measureInWindow((x, y) => show(x - PAD, y));
      else show(16, windowHeight - insets.bottom - BAR_HEIGHT * 2);
    };
    // With the keyboard up, let the composer settle first so the menu opens where the button ends up.
    if (Keyboard.isVisible()) {
      Keyboard.dismiss();
      setTimeout(open, 290);
    } else {
      open();
    }
  };

  const runPhotoPick = (from: "library" | "camera") => {
    setAttachMenuOpen(false);
    if (picturesRef.current.length >= MOBILE_LIMITS.attachmentsPerMessage) {
      onNotice(FULL_NOTICE);
      return;
    }
    if (from === "camera" && onOpenCamera) {
      setTimeout(onOpenCamera, 120);
      return;
    }
    setTimeout(() => void add(from), 120);
  };

  const addShot = async (shot: CameraShot): Promise<ShotResult> => {
    const now = picturesRef.current;
    if (now.length >= MOBILE_LIMITS.attachmentsPerMessage) return "full";
    const used = now.reduce((n, p) => n + p.attachment.data.length, 0);
    setBusy(true);
    try {
      const picture = await shrinkPhoto(shot.uri, shot.width, shot.height, MOBILE_LIMITS.attachmentChars - used);
      if (!picture) return "too-big";
      if (picturesRef.current.length >= MOBILE_LIMITS.attachmentsPerMessage) return "full";
      const next = [...picturesRef.current, picture];
      picturesRef.current = next;
      setPictures(next);
      return "added";
    } catch {
      return "failed";
    } finally {
      setBusy(false);
    }
  };

  const addFromGlasses = async () => {
    setAttachMenuOpen(false);
    if (picturesRef.current.length >= MOBILE_LIMITS.attachmentsPerMessage) {
      onNotice(FULL_NOTICE);
      return;
    }
    setBusy(true);
    try {
      const { picture } = await glassesVision.capture();
      const got = await addShot(picture);
      if (got === "full") onNotice(FULL_NOTICE);
      else if (got === "too-big") onNotice("That photo was too big to send, so I left it out.");
      else if (got === "failed") onNotice("Couldn't add the photo from your glasses. Try again.");
    } catch (e) {
      onNotice(visionErrorWords(e));
    } finally {
      setBusy(false);
    }
  };

  useImperativeHandle(
    ref,
    () => ({
      room: () => MOBILE_LIMITS.attachmentsPerMessage - picturesRef.current.length,
      addPhoto: addShot,
      openLibrary: () => runPhotoPick("library"),
      closePreview: () => setViewing(null),
    }),
  );

  const removePicture = (i: number) => {
    void Haptics.selectionAsync();
    setPictures((list) => list.filter((_, j) => j !== i));
    // Keep the preview on the photo you were looking at when an earlier one goes.
    setViewing((v) => (v !== null && i < v ? v - 1 : v));
  };

  const thumbStrip =
    pictures.length > 0 ? (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        contentContainerStyle={styles.thumbs}
      >
        {pictures.map((p, i) => {
          const active = viewing === i;
          return (
            <View key={p.uri}>
              <Pressable
                onPress={() => {
                  void Haptics.selectionAsync();
                  setViewing(active ? null : i);
                }}
                style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}
                accessibilityRole="button"
                accessibilityLabel={active ? "Collapse photo" : `View photo ${i + 1}`}
                accessibilityState={{ expanded: active }}
              >
                <Image
                  source={{ uri: p.uri }}
                  style={[styles.thumb, { backgroundColor: c.code, borderColor: active ? c.accent : "transparent" }]}
                  contentFit="cover"
                />
              </Pressable>
              <Pressable
                onPress={() => removePicture(i)}
                style={[styles.remove, { backgroundColor: c.text }]}
                hitSlop={8}
                accessibilityLabel="Remove photo"
              >
                <X size={11} color={c.bg} strokeWidth={3} />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    ) : null;

  const stage =
    viewing !== null && pictures[viewing] ? (
      <AttachmentStage
        pictures={pictures}
        index={viewing}
        maxHeight={(previewRoom ?? windowHeight * 0.5) - pillHeight - STAGE_GAP}
        onIndexChange={setViewing}
        onRemove={removePicture}
        onClose={() => {
          void Haptics.selectionAsync();
          setViewing(null);
        }}
      />
    ) : null;

  const measurePill = (h: number) => {
    const next = Math.round(h);
    if (Math.abs(next - pillHeight) >= 1) setPillHeight(next);
  };

  const stopVoice = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (dictation.listening) dictation.stop();
    if (__DEV__ && previewListening) setPreviewListening(false);
  };

  const cancelVoice = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (dictation.listening) dictation.cancel();
    if (__DEV__ && previewListening) setPreviewListening(false);
    setText(before.current);
  };

  const startVoice = async () => {
    if (listening) {
      stopVoice();
      return;
    }
    before.current = text;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    await dictation.start();
  };

  const quoteChip = quote ? (
    <Animated.View entering={FadeIn.duration(160)} style={[styles.quote, squircle(CONTROL / 2 - 4), { backgroundColor: c.accentSoft }]}>
      <CornerUpLeft size={13} color={c.textSecondary} strokeWidth={2.2} />
      <Text style={[styles.quoteText, { color: c.textSecondary }]} numberOfLines={1} ellipsizeMode="tail">
        {stripMarkdown(quote) || quote.trim()}
      </Text>
      <Pressable
        onPress={() => {
          void Haptics.selectionAsync();
          setQuote(null);
        }}
        hitSlop={{ top: 8, bottom: 6, left: 6, right: 8 }}
        style={({ pressed }) => [styles.quoteClose, { opacity: pressed ? 0.5 : 1 }]}
        accessibilityRole="button"
        accessibilityLabel="Remove quote"
      >
        <X size={14} color={c.textSecondary} strokeWidth={2.4} />
      </Pressable>
    </Animated.View>
  ) : null;

  // Anchored Liquid Glass popover menu (replaces the disconnected ActionSheetIOS), shared by both modes.
  const attachMenu = (
    <Modal
      visible={attachMenuOpen}
      transparent
      animationType="fade"
      onRequestClose={() => setAttachMenuOpen(false)}
    >
      <View style={styles.popoverBackdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setAttachMenuOpen(false)} />
        <View style={[styles.popoverAnchor, menuAt]}>
          <GlassSurface radius={20} style={[styles.popoverCard, { borderColor: c.border }]}>
            <Pressable
              onPress={() => runPhotoPick("camera")}
              style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              <Camera size={16} color={c.text} strokeWidth={1.95} />
              <Text style={[styles.popoverLabel, { color: c.text }]}>Camera</Text>
            </Pressable>

            <Pressable
              onPress={() => runPhotoPick("library")}
              style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.68 : 1 }]}
              accessibilityRole="button"
            >
              <ImageIcon size={16} color={c.text} strokeWidth={1.95} />
              <Text style={[styles.popoverLabel, { color: c.text }]}>Photos</Text>
            </Pressable>

            {glassesSetUp(glasses) && (
              <Pressable
                onPress={() => void addFromGlasses()}
                style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.68 : 1 }]}
                accessibilityRole="button"
              >
                <Glasses size={16} color={c.text} strokeWidth={1.95} />
                <Text style={[styles.popoverLabel, { color: c.text }]}>Glasses camera</Text>
              </Pressable>
            )}

            {(onNewTask || onNewAgent) && (
              <>
                <View style={[styles.popoverSep, { backgroundColor: c.borderSubtle }]} />
                {onNewTask && (
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setAttachMenuOpen(false);
                      setTimeout(() => onNewTask(), 120);
                    }}
                    style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.68 : 1 }]}
                    accessibilityRole="button"
                  >
                    <ListChecks size={16} color={c.text} strokeWidth={1.95} />
                    <Text style={[styles.popoverLabel, { color: c.text }]}>New task</Text>
                  </Pressable>
                )}
                {onNewAgent && (
                  <Pressable
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setAttachMenuOpen(false);
                      setTimeout(() => onNewAgent(), 120);
                    }}
                    style={({ pressed }) => [styles.popoverRow, { opacity: pressed ? 0.68 : 1 }]}
                    accessibilityRole="button"
                  >
                    <MessageSquarePlus size={16} color={c.text} strokeWidth={1.95} />
                    <Text style={[styles.popoverLabel, { color: c.text }]}>New thread</Text>
                  </Pressable>
                )}
              </>
            )}

            {managers.length > 0 && (
              <>
                <View style={[styles.popoverSep, { backgroundColor: c.borderSubtle }]} />
                <Text style={[styles.popoverKicker, { color: c.textSecondary }]}>Managers</Text>
                <ScrollView
                  style={{ maxHeight: Math.min(236, windowHeight * 0.3) }}
                  bounces={managers.length > 4}
                  showsVerticalScrollIndicator={managers.length > 4}
                >
                  {managers.map((m) => (
                    <Pressable
                      key={`${m.hostId}|${m.workdeskId}`}
                      onPress={() => pickManager(m)}
                      style={({ pressed }) => [styles.managerRow, { opacity: pressed ? 0.68 : 1 }]}
                      accessibilityRole="button"
                      accessibilityLabel={
                        m.linked ? `Write to ${m.name}, ${STATUS_WORDS[m.status]}` : `Link ${m.name}, not linked`
                      }
                    >
                      <View
                        style={[
                          styles.managerDot,
                          m.linked
                            ? { backgroundColor: m.status === "online" ? c.green : m.status === "asleep" ? c.amber : c.textMuted }
                            : { borderWidth: 1.5, borderColor: c.textMuted },
                        ]}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.managerName, { color: m.linked ? c.text : c.textSecondary }]} numberOfLines={1}>
                          {m.name}
                        </Text>
                        {!!m.hostName && (
                          <Text style={[styles.managerMeta, { color: c.textSecondary }]} numberOfLines={1}>
                            {m.hostName}
                          </Text>
                        )}
                      </View>
                      <Text style={[styles.managerMeta, { color: c.textSecondary }]}>
                        {m.linked ? STATUS_WORDS[m.status] : "Not linked"}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              </>
            )}
          </GlassSurface>
        </View>
      </View>
    </Modal>
  );

  // Say plainly that this one leaves the chat, before it is sent.
  const addressedHint = addressed ? (
    <Text style={[styles.caption, { color: c.textSecondary, paddingTop: 2 }]} numberOfLines={1}>
      Goes to {addressed.manager.name}'s manager · {STATUS_WORDS[addressed.manager.status]}
    </Text>
  ) : null;

  // Typing takes the round button for Send, so while it works Stop keeps a place of its own.
  const whileRunning =
    running && canSend ? (
      <Animated.View entering={FadeIn.duration(160)} style={styles.runRow}>
        {canSendAfter && (
          <Pressable
            onPress={() => send("after")}
            hitSlop={6}
            style={({ pressed }) => [styles.runBtn, { backgroundColor: c.surfaceHover, opacity: pressed ? 0.7 : 1 }]}
            accessibilityRole="button"
            accessibilityHint="Waits until the agent finishes what it's doing"
          >
            <ListEnd size={13} color={c.textSecondary} strokeWidth={2.2} />
            <Text style={[styles.runText, { color: c.textSecondary }]}>Send after this</Text>
          </Pressable>
        )}
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={onStop}
          hitSlop={6}
          style={({ pressed }) => [styles.runBtn, { backgroundColor: c.surfaceHover, opacity: pressed ? 0.7 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel="Stop"
        >
          <Square size={9} color={c.text} fill={c.text} />
          <Text style={[styles.runText, { color: c.text }]}>Stop</Text>
        </Pressable>
      </Animated.View>
    ) : null;

  if (listening) {
    return (
      <View style={styles.root}>
        {stage}
        <View onLayout={(e) => measurePill(e.nativeEvent.layout.height)}>
          <GlassSurface radius={BAR_HEIGHT / 2} style={styles.voiceWrap}>
            {quoteChip}
            {addressedHint}
            {thumbStrip}
            {whileRunning}
            <View style={[styles.voiceStrip, { backgroundColor: c.surfaceHover, borderColor: c.borderSubtle }]}>
              <View style={styles.voiceLeft}>
                <Pulse on>
                  <View style={[styles.voiceDot, { backgroundColor: c.red }]} />
                </Pulse>
                <Text style={[styles.voiceLabel, { color: c.text }]}>Listening</Text>
                <Text style={[styles.voiceHint, { color: c.textSecondary }]} numberOfLines={1}>
                  Speak now
                </Text>
              </View>
              <Pressable
                onPress={cancelVoice}
                hitSlop={8}
                style={({ pressed }) => [styles.cancelVoice, { backgroundColor: pressed ? c.surfaceHover : c.surfaceElevated }]}
                accessibilityRole="button"
                accessibilityLabel="Cancel voice"
              >
                <X size={13} color={c.textSecondary} strokeWidth={2.4} />
                <Text style={[styles.cancelVoiceText, { color: c.textSecondary }]}>Cancel</Text>
              </Pressable>
            </View>

            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={setText}
              placeholder="Listening… tap Stop voice when done"
              placeholderTextColor={c.textMuted}
              multiline
              editable={!disabled}
              onFocus={() => onFocusChange?.(true)}
              onBlur={() => onFocusChange?.(false)}
              style={[styles.voiceInput, { color: c.text }]}
              accessibilityLabel="Message"
            />

            <View style={styles.voiceBar}>
              <Pressable
                ref={attachRef}
                onPress={attach}
                disabled={disabled || busy}
                hitSlop={8}
                style={({ pressed }) => [styles.iconBtn, { backgroundColor: pressed ? c.surfaceHover : "transparent" }]}
                accessibilityLabel="Add a photo, task, agent or manager"
              >
                {busy ? <ImagePlus size={18} color={c.textMuted} /> : <Plus size={20} color={c.textSecondary} />}
              </Pressable>
              <View style={{ flex: 1 }} />
              <Pressable
                onPress={stopVoice}
                disabled={disabled}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.stopVoicePill,
                  { backgroundColor: c.surfaceHover, borderColor: c.border, opacity: pressed ? 0.78 : 1 },
                ]}
                accessibilityRole="button"
                accessibilityLabel="Stop voice"
              >
                <Square size={10} color={c.text} fill={c.text} />
                <Text style={[styles.stopVoiceText, { color: c.text }]}>Stop voice</Text>
              </Pressable>
              <Pressable
                onPress={() => send()}
                disabled={!canSend}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.primaryOrb,
                  { backgroundColor: canSend ? c.accent : c.surfaceHover, opacity: pressed ? 0.8 : 1 },
                ]}
                accessibilityLabel="Send"
              >
                <ArrowUp size={18} color={canSend ? c.accentForeground : c.textMuted} strokeWidth={2.4} />
              </Pressable>
            </View>
            {busy && <Text style={[styles.caption, { color: c.textMuted }]}>Getting the photo ready…</Text>}
          </GlassSurface>
        </View>
        {attachMenu}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      {stage}
      <View onLayout={(e) => measurePill(e.nativeEvent.layout.height)}>
        <GlassSurface radius={BAR_HEIGHT / 2} interactive style={styles.pillWrap}>
          {quoteChip}
          {addressedHint}
          {thumbStrip}
          {whileRunning}

          <View style={styles.singleRow}>
            <Pressable
              ref={attachRef}
              onPress={attach}
              disabled={disabled || busy}
              hitSlop={8}
              style={({ pressed }) => [styles.iconBtn, { backgroundColor: pressed ? c.accentSoft : "transparent" }]}
              accessibilityLabel="Add a photo, task, agent or manager"
            >
              {busy ? <ImagePlus size={18} color={c.textMuted} /> : <Plus size={22} color={c.textSecondary} />}
            </Pressable>

            <View style={styles.inputWrap}>
              {text.length === 0 && (
                <Text
                  pointerEvents="none"
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  style={[styles.placeholderOverlay, { color: c.textMuted }]}
                >
                  {compact ? "Message" : quote ? "Reply" : placeholder}
                </Text>
              )}
              <TextInput
                ref={inputRef}
                value={text}
                onChangeText={setText}
                placeholder=""
                multiline
                scrollEnabled={text.length > 0}
                editable={!disabled}
                onFocus={() => onFocusChange?.(true)}
                onBlur={() => onFocusChange?.(false)}
                style={[styles.rowInput, text.length === 0 && styles.rowInputEmpty, { color: c.text }]}
                accessibilityLabel="Message"
              />
            </View>

            {(canSend || running) && (
              <Pressable
                onPress={startVoice}
                disabled={disabled}
                hitSlop={8}
                style={({ pressed }) => [styles.iconBtn, { backgroundColor: pressed ? c.accentSoft : "transparent" }]}
                accessibilityLabel="Dictate"
              >
                <Mic size={19} color={c.textSecondary} />
              </Pressable>
            )}

            {canSend ? (
              <Pressable
                onPress={() => send()}
                hitSlop={8}
                style={({ pressed }) => [styles.primaryOrb, { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 }]}
                accessibilityLabel="Send"
              >
                <ArrowUp size={18} color={c.accentForeground} strokeWidth={2.5} />
              </Pressable>
            ) : running ? (
              <Pressable
                onPress={onStop}
                hitSlop={8}
                style={({ pressed }) => [styles.primaryOrb, { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 }]}
                accessibilityLabel="Stop"
              >
                <Square size={12} color={c.accentForeground} fill={c.accentForeground} />
              </Pressable>
            ) : (
              <Pressable
                onPress={startVoice}
                disabled={disabled}
                hitSlop={8}
                style={({ pressed }) => [styles.primaryOrb, { backgroundColor: c.accent, opacity: pressed ? 0.8 : 1 }]}
                accessibilityLabel="Dictate"
              >
                <Mic size={18} color={c.accentForeground} strokeWidth={2.2} />
              </Pressable>
            )}
          </View>

          {busy && <Text style={[styles.caption, { color: c.textMuted }]}>Getting the photo ready…</Text>}
        </GlassSurface>
      </View>
      {attachMenu}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, gap: STAGE_GAP },
  pillWrap: {
    padding: PAD,
    gap: 6,
  },
  runRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2 },
  runBtn: { flexDirection: "row", alignItems: "center", gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16 },
  runText: { fontSize: 13, fontWeight: "600", letterSpacing: -0.1 },
  quote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 32,
    paddingLeft: 12,
    paddingRight: 4,
  },
  quoteText: { flex: 1, fontSize: 13, lineHeight: 17, letterSpacing: -0.05 },
  quoteClose: { width: 26, height: 26, alignItems: "center", justifyContent: "center" },
  singleRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 4,
    minHeight: CONTROL,
  },
  iconBtn: {
    width: CONTROL,
    height: CONTROL,
    borderRadius: CONTROL / 2,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  inputWrap: {
    flex: 1,
    minHeight: CONTROL,
    justifyContent: "center",
  },
  placeholderOverlay: {
    position: "absolute",
    left: 2,
    right: 2,
    fontSize: 16,
    lineHeight: LINE,
  },
  rowInput: {
    width: "100%",
    fontSize: 16,
    lineHeight: LINE,
    minHeight: CONTROL,
    maxHeight: LINE * MAX_LINES + 19,
    paddingTop: 9,
    paddingBottom: 10,
    paddingHorizontal: 2,
    textAlignVertical: "center",
  },
  rowInputEmpty: {
    height: CONTROL,
    maxHeight: CONTROL,
  },
  primaryOrb: {
    width: CONTROL,
    height: CONTROL,
    borderRadius: CONTROL / 2,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
  },
  voiceWrap: {
    paddingTop: 10,
    paddingHorizontal: 12,
    paddingBottom: 9,
    gap: 8,
  },
  voiceStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 6,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  voiceLeft: { flexDirection: "row", alignItems: "center", gap: 7, flex: 1 },
  voiceDot: { width: 8, height: 8, borderRadius: 4 },
  voiceLabel: { fontSize: type.caption, fontWeight: "700" },
  voiceHint: { fontSize: type.caption },
  cancelVoice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  cancelVoiceText: { fontSize: type.caption, fontWeight: "600" },
  voiceInput: {
    fontSize: type.body,
    lineHeight: LINE,
    minHeight: LINE + 6,
    maxHeight: LINE * MAX_LINES,
    paddingHorizontal: 4,
    textAlignVertical: "top",
  },
  voiceBar: { flexDirection: "row", alignItems: "center", gap: 8 },
  stopVoicePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 36,
    paddingHorizontal: 13,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  stopVoiceText: { fontSize: type.caption, fontWeight: "700" },
  thumbs: { gap: 8, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 2 },
  thumb: { width: 60, height: 60, borderRadius: 13, borderCurve: "continuous", borderWidth: 2 },
  remove: { position: "absolute", top: -5, right: -5, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  caption: { fontSize: type.caption, paddingHorizontal: 8, paddingBottom: 2 },
  popoverBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.22)" },
  popoverAnchor: { position: "absolute" },
  popoverCard: {
    minWidth: 196,
    paddingVertical: 5,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#000",
    shadowOpacity: 0.28,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  popoverRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  popoverLabel: { fontSize: 15, fontWeight: "600", letterSpacing: -0.15 },
  popoverKicker: { fontSize: 12, fontWeight: "600", paddingHorizontal: 15, paddingTop: 6, paddingBottom: 3 },
  managerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    width: 262,
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  managerDot: { width: 8, height: 8, borderRadius: 4, marginHorizontal: 4 },
  managerName: { fontSize: 15, fontWeight: "600", letterSpacing: -0.15 },
  managerMeta: { fontSize: 12, fontWeight: "500" },
  popoverSep: { height: StyleSheet.hairlineWidth, marginHorizontal: 12, marginVertical: 3 },
});
