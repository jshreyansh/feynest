import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Check, Copy } from "lucide-react-native";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Renderer, useMarkdown } from "react-native-marked";
import { type, useTheme, type Palette } from "./theme";

function CodeBlock({ code, language, c }: { code: string; language?: string; c: Palette }) {
  const [copied, setCopied] = useState(false);
  const onCopy = () => {
    void Clipboard.setStringAsync(code);
    void Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  return (
    <View style={[codeStyles.wrap, { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]}>
      <View style={[codeStyles.head, { backgroundColor: c.codeHeader, borderBottomColor: c.borderSubtle }]}>
        <Text style={[codeStyles.lang, { color: c.textMuted }]}>{language?.trim() || "code"}</Text>
        <Pressable onPress={onCopy} hitSlop={8} style={codeStyles.copyBtn} accessibilityRole="button" accessibilityLabel="Copy code">
          {copied ? <Check size={13} color={c.green} /> : <Copy size={13} color={c.textMuted} />}
          <Text style={[codeStyles.copyText, { color: copied ? c.green : c.textMuted }]}>{copied ? "Copied" : "Copy"}</Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={codeStyles.body}>
        <Text style={[codeStyles.text, { color: c.text }]} selectable>
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

class FeynestRenderer extends Renderer {
  constructor(private readonly palette: Palette) {
    // Keep inline chat text non-selectable on single tap so tapping never bulk-copies;
    // long-pressing opens MessageFocusOverlay with native iOS draggable partial selection.
    super({ selectable: false });
  }

  override code(text: string, language?: string): ReactNode {
    return <CodeBlock key={this.getKey()} code={text} language={language} c={this.palette} />;
  }
}

/** A reply's markdown: clean typography, upright inline code, and copyable code blocks. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { c, dark } = useTheme();
  const options = useMemo(
    () => ({
      colorScheme: (dark ? "dark" : "light") as "dark" | "light",
      renderer: new FeynestRenderer(c),
      styles: {
        text: { color: c.text, fontSize: type.body, lineHeight: 23.5 },
        paragraph: { paddingVertical: 3.5 },
        strong: { fontWeight: "600" as const, color: c.text },
        em: { fontStyle: "italic" as const },
        link: { color: c.text, textDecorationLine: "underline" as const },
        li: { color: c.text, fontSize: type.body, lineHeight: 23.5 },
        list: { marginVertical: 3 },
        h1: { color: c.text, fontSize: 20, fontWeight: "700" as const, letterSpacing: -0.3, marginTop: 10, marginBottom: 4 },
        h2: { color: c.text, fontSize: 18, fontWeight: "700" as const, letterSpacing: -0.2, marginTop: 10, marginBottom: 4 },
        h3: { color: c.text, fontSize: 16.5, fontWeight: "600" as const, marginTop: 8, marginBottom: 2 },
        codespan: {
          fontFamily: type.mono,
          fontStyle: "normal" as const,
          fontSize: 13.5,
          backgroundColor: c.code,
          color: c.text,
        },
        code: { backgroundColor: c.codeBg, borderRadius: 12, padding: 12, marginVertical: 6 },
        codeText: { fontFamily: type.mono, fontSize: 13, color: c.text, lineHeight: 19 },
        blockquote: { borderLeftWidth: 3, borderLeftColor: c.border, paddingLeft: 12, marginVertical: 5 },
        hr: { backgroundColor: c.borderSubtle, height: 1, marginVertical: 12 },
        table: { borderColor: c.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: "hidden" as const, marginVertical: 8 },
        tableRow: { borderBottomColor: c.borderSubtle, borderBottomWidth: StyleSheet.hairlineWidth },
        tableCell: { borderColor: c.borderSubtle, paddingHorizontal: 10, paddingVertical: 8 },
      },
      theme: { colors: { text: c.text, link: c.text, border: c.border, code: c.code, background: "transparent" } },
    }),
    [c, dark],
  );
  const nodes = useMarkdown(text, options);
  return <View>{nodes}</View>;
});

const codeStyles = StyleSheet.create({
  wrap: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", marginVertical: 6 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  lang: { fontFamily: type.mono, fontSize: 11, fontWeight: "500" },
  copyBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  copyText: { fontSize: 11, fontWeight: "500" },
  body: { paddingHorizontal: 12, paddingVertical: 10 },
  text: { fontFamily: type.mono, fontSize: 12.5, lineHeight: 19 },
});

