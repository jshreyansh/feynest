import { memo, useMemo } from "react";
import { View } from "react-native";
import { useMarkdown } from "react-native-marked";
import { type, useTheme } from "./theme";

/** A reply's markdown: bold, lists, code, links, tables, in the app's colours. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { c, dark } = useTheme();
  const styles = useMemo(
    () => ({
      text: { color: c.text, fontSize: type.body, lineHeight: 23 },
      paragraph: { paddingVertical: 3 },
      strong: { fontWeight: "600" as const, color: c.text },
      em: { fontStyle: "italic" as const },
      link: { color: c.text, textDecorationLine: "underline" as const },
      li: { color: c.text, fontSize: type.body, lineHeight: 23 },
      list: { marginVertical: 2 },
      h1: { color: c.text, fontSize: 21, fontWeight: "700" as const, marginTop: 8, marginBottom: 4 },
      h2: { color: c.text, fontSize: 19, fontWeight: "700" as const, marginTop: 8, marginBottom: 4 },
      h3: { color: c.text, fontSize: 17, fontWeight: "600" as const, marginTop: 6, marginBottom: 2 },
      codespan: { fontFamily: type.mono, fontSize: 14, backgroundColor: c.code, color: c.text },
      code: { backgroundColor: c.code, borderRadius: 10, padding: 12, marginVertical: 6 },
      codeText: { fontFamily: type.mono, fontSize: 13, color: c.text, lineHeight: 19 },
      blockquote: { borderLeftWidth: 3, borderLeftColor: c.border, paddingLeft: 10, marginVertical: 4 },
      hr: { backgroundColor: c.border, height: 1, marginVertical: 10 },
      table: { borderColor: c.border, borderWidth: 1, borderRadius: 8, marginVertical: 6 },
      tableCell: { borderColor: c.border, padding: 6 },
    }),
    [c],
  );
  const nodes = useMarkdown(text, {
    colorScheme: dark ? "dark" : "light",
    styles,
    theme: { colors: { text: c.text, link: c.text, border: c.border, code: c.code, background: "transparent" } },
  });
  return <View>{nodes}</View>;
});

