import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { Check, ChevronDown, ChevronUp, Copy } from "lucide-react-native";
import { memo, useMemo, useState, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Renderer, useMarkdown } from "react-native-marked";
import Animated from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useFold } from "./fold";
import { type, useTheme, type Palette } from "./theme";

/** A code block longer than this folds into a card you can open. */
export const CODE_FOLD_LINES = 14;
/** How many lines a folded code card still shows. */
const CODE_PEEK_LINES = 8;
const CODE_LINE = 19;
const CODE_PAD = 10;

function CodeBlock({ code, language, c, fold }: { code: string; language?: string; c: Palette; fold: boolean }) {
  const [copied, setCopied] = useState(false);
  const lines = useMemo(() => code.replace(/\n+$/, "").split("\n").length, [code]);
  // Decided once, when the block first appears: code still streaming in never folds under the reader.
  const [foldable] = useState(() => fold && lines > CODE_FOLD_LINES);
  const [expanded, setExpanded] = useState(false);
  const folded = foldable && !expanded;
  const peek = CODE_PEEK_LINES * CODE_LINE + CODE_PAD * 2;
  const { onContentLayout, clipStyle, fadeStyle } = useFold({ folded, collapsedHeight: peek });
  const lang = language?.trim() || "code";

  const onCopy = () => {
    void Clipboard.setStringAsync(code);
    void Haptics.selectionAsync();
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  const toggle = () => {
    void Haptics.selectionAsync();
    setExpanded((v) => !v);
  };

  return (
    <View style={[codeStyles.wrap, { backgroundColor: c.codeBg, borderColor: c.borderSubtle }]}>
      <View style={[codeStyles.head, { backgroundColor: c.codeHeader, borderBottomColor: c.borderSubtle }]}>
        <Text style={[codeStyles.lang, { color: c.textMuted }]} numberOfLines={1}>
          {lines > 1 ? `${lang} · ${lines} lines` : lang}
        </Text>
        <View style={codeStyles.actions}>
          {foldable && (
            <Pressable
              onPress={toggle}
              hitSlop={8}
              style={codeStyles.copyBtn}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              accessibilityLabel={expanded ? "Collapse code" : `Expand all ${lines} lines`}
            >
              {expanded ? <ChevronUp size={13} color={c.textMuted} /> : <ChevronDown size={13} color={c.textMuted} />}
              <Text style={[codeStyles.copyText, { color: c.textMuted }]}>{expanded ? "Collapse" : "Expand"}</Text>
            </Pressable>
          )}
          <Pressable onPress={onCopy} hitSlop={8} style={codeStyles.copyBtn} accessibilityRole="button" accessibilityLabel="Copy code">
            {copied ? <Check size={13} color={c.green} /> : <Copy size={13} color={c.textMuted} />}
            <Text style={[codeStyles.copyText, { color: copied ? c.green : c.textMuted }]}>{copied ? "Copied" : "Copy"}</Text>
          </Pressable>
        </View>
      </View>
      <Animated.View style={[{ overflow: "hidden" }, foldable ? clipStyle : null]}>
        <View onLayout={foldable ? onContentLayout : undefined}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={codeStyles.body}>
            <Text style={[codeStyles.text, { color: c.text }]} selectable>
              {code}
            </Text>
          </ScrollView>
        </View>
        {foldable && (
          // The card is opaque, so a real fade works here, on a wallpaper too.
          <Animated.View pointerEvents="none" style={[codeStyles.fade, fadeStyle]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none">
              <Defs>
                <LinearGradient id="code-fold" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={c.codeBg} stopOpacity={0} />
                  <Stop offset="70%" stopColor={c.codeBg} stopOpacity={0.9} />
                  <Stop offset="100%" stopColor={c.codeBg} stopOpacity={1} />
                </LinearGradient>
              </Defs>
              <Rect x="0" y="0" width="100%" height="100%" fill="url(#code-fold)" />
            </Svg>
          </Animated.View>
        )}
      </Animated.View>
      {folded && (
        <Pressable
          onPress={toggle}
          style={({ pressed }) => [codeStyles.more, { borderTopColor: c.borderSubtle, opacity: pressed ? 0.6 : 1 }]}
          accessibilityRole="button"
          accessibilityLabel={`Show all ${lines} lines`}
        >
          <Text style={[codeStyles.moreText, { color: c.textSecondary }]}>Show all {lines} lines</Text>
          <ChevronDown size={13} color={c.textSecondary} />
        </Pressable>
      )}
    </View>
  );
}

class FeynestRenderer extends Renderer {
  constructor(
    private readonly palette: Palette,
    private readonly foldCode: boolean,
    selectable: boolean,
  ) {
    // Chat text stays non-selectable on a single tap so tapping never bulk-copies;
    // long-pressing opens MessageFocusOverlay with native iOS draggable partial selection.
    super({ selectable });
  }

  override code(text: string, language?: string): ReactNode {
    return <CodeBlock key={this.getKey()} code={text} language={language} c={this.palette} fold={this.foldCode} />;
  }
}

export type MarkdownVariant = "chat" | "reader";

/**
 * A reply's markdown: clean typography, upright inline code, and copyable code blocks
 * that fold into a card past `CODE_FOLD_LINES` (unless `foldCode` is off, as for a
 * reply that's still arriving). `reader` is the roomier type of the Reader sheet.
 */
export const Markdown = memo(function Markdown({
  text,
  foldCode = true,
  variant = "chat",
}: {
  text: string;
  foldCode?: boolean;
  variant?: MarkdownVariant;
}) {
  const { c, dark } = useTheme();
  const reader = variant === "reader";
  const options = useMemo(() => {
    const body = reader ? 17 : type.body;
    const lh = reader ? 27 : 23.5;
    return {
      colorScheme: (dark ? "dark" : "light") as "dark" | "light",
      renderer: new FeynestRenderer(c, foldCode, reader),
      styles: {
        text: { color: c.text, fontSize: body, lineHeight: lh, ...(reader ? { letterSpacing: -0.15 } : null) },
        paragraph: { paddingVertical: reader ? 6 : 3.5 },
        strong: { fontWeight: "600" as const, color: c.text },
        em: { fontStyle: "italic" as const },
        link: { color: c.text, textDecorationLine: "underline" as const },
        li: { color: c.text, fontSize: body, lineHeight: lh },
        list: { marginVertical: reader ? 6 : 3 },
        h1: { color: c.text, fontSize: reader ? 26 : 20, fontWeight: "700" as const, letterSpacing: reader ? -0.6 : -0.3, marginTop: reader ? 18 : 10, marginBottom: reader ? 8 : 4 },
        h2: { color: c.text, fontSize: reader ? 22 : 18, fontWeight: "700" as const, letterSpacing: reader ? -0.45 : -0.2, marginTop: reader ? 18 : 10, marginBottom: reader ? 6 : 4 },
        h3: { color: c.text, fontSize: reader ? 19 : 16.5, fontWeight: "600" as const, letterSpacing: reader ? -0.25 : 0, marginTop: reader ? 14 : 8, marginBottom: reader ? 4 : 2 },
        codespan: {
          fontFamily: type.mono,
          fontStyle: "normal" as const,
          fontSize: reader ? 15 : 13.5,
          backgroundColor: c.code,
          color: c.text,
        },
        code: { backgroundColor: c.codeBg, borderRadius: 12, padding: 12, marginVertical: 6 },
        codeText: { fontFamily: type.mono, fontSize: 13, color: c.text, lineHeight: 19 },
        blockquote: { borderLeftWidth: 3, borderLeftColor: c.border, paddingLeft: 12, marginVertical: reader ? 8 : 5 },
        hr: { backgroundColor: c.borderSubtle, height: 1, marginVertical: reader ? 18 : 12 },
        table: { borderColor: c.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: "hidden" as const, marginVertical: 8 },
        tableRow: { borderBottomColor: c.borderSubtle, borderBottomWidth: StyleSheet.hairlineWidth },
        tableCell: { borderColor: c.borderSubtle, paddingHorizontal: 10, paddingVertical: 8 },
      },
      theme: { colors: { text: c.text, link: c.text, border: c.border, code: c.code, background: "transparent" } },
    };
  }, [c, dark, foldCode, reader]);
  const nodes = useMarkdown(text, options);
  return <View>{nodes}</View>;
});

/**
 * A synchronous guess at how tall `text` renders in a chat bubble `width` wide, so a
 * long reply can start folded on its very first frame instead of flashing open first.
 * Deliberately simple; the real measurement corrects it a frame later.
 */
export function estimateMarkdownHeight(text: string, width: number): number {
  if (!text) return 0;
  const charsPerLine = Math.max(18, Math.floor(width / 7.9));
  let h = 0;
  let inCode = false;
  let codeLines = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    if (/^\s*(```|~~~)/.test(line)) {
      if (inCode) {
        h += Math.min(codeLines, CODE_FOLD_LINES < codeLines ? CODE_PEEK_LINES : codeLines) * CODE_LINE + 32 + CODE_PAD * 2 + 12;
        codeLines = 0;
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      codeLines += 1;
      continue;
    }
    if (!line.trim()) {
      h += 7;
      continue;
    }
    const heading = /^(#{1,3})\s/.exec(line);
    const lh = heading ? (heading[1].length === 1 ? 30 : 27) : 23.5;
    h += Math.max(1, Math.ceil(line.length / charsPerLine)) * lh + (heading ? 12 : 0);
  }
  if (inCode) h += codeLines * CODE_LINE + 32 + CODE_PAD * 2;
  return Math.round(h);
}

export interface MarkdownSection {
  /** The heading that opens it; null for anything before the first heading. */
  heading: string | null;
  level: number;
  text: string;
}

/** Splits markdown at its #, ## and ### headings (never inside code), for the Reader's chapter chips. */
export function markdownSections(text: string): MarkdownSection[] {
  const out: MarkdownSection[] = [];
  let cur: MarkdownSection = { heading: null, level: 0, text: "" };
  let inCode = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
    const m = !inCode ? /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (m) {
      if (cur.text.trim() || cur.heading) out.push(cur);
      cur = { heading: m[2].replace(/[*_`]/g, "").trim(), level: m[1].length, text: `${line}\n` };
    } else {
      cur.text += `${line}\n`;
    }
  }
  if (cur.text.trim() || cur.heading) out.push(cur);
  return out;
}

const codeStyles = StyleSheet.create({
  wrap: { borderRadius: 12, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", marginVertical: 6 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  lang: { flexShrink: 1, fontFamily: type.mono, fontSize: 11, fontWeight: "500" },
  actions: { flexDirection: "row", alignItems: "center", gap: 14 },
  copyBtn: { flexDirection: "row", alignItems: "center", gap: 4 },
  copyText: { fontSize: 11, fontWeight: "500" },
  body: { paddingHorizontal: 12, paddingVertical: CODE_PAD },
  text: { fontFamily: type.mono, fontSize: 12.5, lineHeight: CODE_LINE },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 56 },
  more: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  moreText: { fontSize: 12, fontWeight: "600" },
});
