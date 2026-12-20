import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { ArrowUp, ImagePlus, Mic, Plus, Square, X } from "lucide-react-native";
import { useRef, useState } from "react";
import { ActionSheetIOS, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { MOBILE_LIMITS } from "../../../../../shared/mobile-protocol";
import { pickPhotos } from "../../chat/photos";
import type { OutPicture } from "../../link/macLink";
import { Pulse } from "../Pulse";
import { type, useTheme } from "../theme";
import { useDictation } from "../useDictation";

const LINE = 21;
const MAX_LINES = 6;

/**
 * The text box. It grows with what you write up to six lines, then scrolls
 * inside itself, so a long message never pushes the chat off the screen.
 * Send clears it at once; the message shows in the chat straight away and
 * the Mac catches up.
 */
export function Composer({
  running,
  disabled,
  placeholder,
  onSend,
  onStop,
  onNotice,
}: {
  running: boolean;
  disabled?: boolean;
  placeholder: string;
  onSend: (text: string, pictures: OutPicture[]) => boolean;
  onStop: () => void;
  onNotice: (words: string) => void;
}) {
  const { c } = useTheme();
  const [text, setText] = useState("");
  const [pictures, setPictures] = useState<OutPicture[]>([]);
  const [height, setHeight] = useState(LINE);
  const [busy, setBusy] = useState(false);
  const before = useRef("");
  const dictation = useDictation((heard) => {
    const lead = before.current;
    setText(lead ? `${lead}${/\s$/.test(lead) ? "" : " "}${heard}` : heard);
  });

  const canSend = !disabled && (text.trim().length > 0 || pictures.length > 0);

  const send = () => {
    if (!canSend) return;
    if (dictation.listening) dictation.stop();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (onSend(text, pictures)) {
      setText("");
      setPictures([]);
      setHeight(LINE);
    }
  };

  const add = async (from: "library" | "camera") => {
    setBusy(true);
    try {
      const used = pictures.reduce((n, p) => n + p.attachment.data.length, 0);
      const got = await pickPhotos(from, MOBILE_LIMITS.attachmentsPerMessage - pictures.length, MOBILE_LIMITS.attachmentChars - used);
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
    if (pictures.length >= MOBILE_LIMITS.attachmentsPerMessage) {
      onNotice(`You can send up to ${MOBILE_LIMITS.attachmentsPerMessage} photos with one message.`);
      return;
    }
    ActionSheetIOS.showActionSheetWithOptions({ options: ["Photo library", "Take a photo", "Cancel"], cancelButtonIndex: 2 }, (i) => {
      if (i === 0) void add("library");
      if (i === 1) void add("camera");
    });
  };

  const mic = async () => {
    if (dictation.listening) {
      dictation.stop();
      return;
    }
    before.current = text;
    const ok = await dictation.start();
    if (!ok && dictation.error) onNotice(dictation.error);
  };

  const boxHeight = Math.min(Math.max(height, LINE), LINE * MAX_LINES);
  return (
    <View style={[styles.wrap, { backgroundColor: c.surface, borderColor: c.border }]}>
      {pictures.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbs}>
          {pictures.map((p, i) => (
            <View key={p.uri}>
              <Image source={{ uri: p.uri }} style={[styles.thumb, { backgroundColor: c.code }]} contentFit="cover" />
              <Pressable onPress={() => setPictures((list) => list.filter((_, j) => j !== i))} style={[styles.remove, { backgroundColor: c.text }]} hitSlop={8} accessibilityLabel="Remove photo">
                <X size={11} color={c.bg} strokeWidth={3} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      )}
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder={dictation.listening ? "Listening" : placeholder}
        placeholderTextColor={c.textMuted}
        multiline
        editable={!disabled}
        scrollEnabled={height > LINE * MAX_LINES}
        onContentSizeChange={(e) => setHeight(e.nativeEvent.contentSize.height)}
        style={[styles.input, { color: c.text, height: boxHeight + 4 }]}
        accessibilityLabel="Message"
      />
      <View style={styles.bar}>
        <Pressable onPress={attach} disabled={disabled || busy} hitSlop={8} style={[styles.round, { backgroundColor: c.surfaceHover }]} accessibilityLabel="Add a photo">
          {busy ? <ImagePlus size={18} color={c.textMuted} /> : <Plus size={19} color={c.textSecondary} />}
        </Pressable>
        <View style={{ flex: 1 }} />
        <Pressable onPress={mic} disabled={disabled} hitSlop={8} style={[styles.round, { backgroundColor: dictation.listening ? c.redSoft : "transparent" }]} accessibilityLabel={dictation.listening ? "Stop dictation" : "Dictate"}>
          <Pulse on={dictation.listening}>
            <Mic size={19} color={dictation.listening ? c.red : c.textSecondary} />
          </Pulse>
        </Pressable>
        {running && !canSend ? (
          <Pressable onPress={onStop} hitSlop={8} style={[styles.round, { backgroundColor: c.text }]} accessibilityLabel="Stop">
            <Square size={13} color={c.bg} fill={c.bg} />
          </Pressable>
        ) : (
          <Pressable onPress={send} disabled={!canSend} hitSlop={8} style={[styles.round, { backgroundColor: canSend ? c.text : c.textFaint }]} accessibilityLabel="Send">
            <ArrowUp size={19} color={c.bg} strokeWidth={2.5} />
          </Pressable>
        )}
      </View>
      {busy && <Text style={[styles.caption, { color: c.textMuted }]}>Getting the photo ready</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: 10, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, paddingTop: 10, paddingHorizontal: 12, paddingBottom: 8, gap: 6 },
  thumbs: { gap: 8, paddingBottom: 4, paddingTop: 2 },
  thumb: { width: 62, height: 62, borderRadius: 12 },
  remove: { position: "absolute", top: -5, right: -5, width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  input: { fontSize: type.body, lineHeight: LINE, paddingTop: 0, paddingBottom: 0, textAlignVertical: "top" },
  bar: { flexDirection: "row", alignItems: "center", gap: 8 },
  round: { width: 34, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  caption: { fontSize: type.caption },
});
