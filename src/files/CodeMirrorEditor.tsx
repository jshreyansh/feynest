import { useEffect, useRef } from "react";
import { Annotation, Compartment, EditorState, Transaction, type Extension } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import {
  highlightSelectionMatches,
  search,
  searchKeymap,
} from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import type { CodeEditorHandle, CodeEditorProps } from "./codeEditorLazy";

const darkHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#807c76", fontStyle: "italic" },
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword], color: "#c084fc" },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue], color: "#86efac" },
  { tag: [tags.number, tags.float, tags.integer, tags.bool], color: "#fbbf24" },
  { tag: [tags.regexp, tags.escape], color: "#fb923c" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.macroName], color: "#5eead4" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: "#93c5fd" },
  { tag: [tags.propertyName, tags.attributeName], color: "#fdba74" },
  { tag: [tags.tagName], color: "#fca5a5" },
  { tag: [tags.atom, tags.constant(tags.variableName), tags.self], color: "#f9a8d4" },
  { tag: [tags.variableName], color: "#e4e2df" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "#a8a49e" },
  { tag: [tags.heading], color: "#f5f4f0", fontWeight: "600" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "#93c5fd", textDecoration: "underline" },
  { tag: [tags.invalid], color: "#f87171" },
]);

const lightHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#8a857f", fontStyle: "italic" },
  { tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword], color: "#7c3aed" },
  { tag: [tags.string, tags.special(tags.string), tags.attributeValue], color: "#15803d" },
  { tag: [tags.number, tags.float, tags.integer, tags.bool], color: "#a16207" },
  { tag: [tags.regexp, tags.escape], color: "#b45309" },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.macroName], color: "#0f766e" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.labelName], color: "#1d4ed8" },
  { tag: [tags.propertyName, tags.attributeName], color: "#7c2d12" },
  { tag: [tags.tagName], color: "#b91c1c" },
  { tag: [tags.atom, tags.constant(tags.variableName), tags.self], color: "#9a3412" },
  { tag: [tags.variableName], color: "#1c1917" },
  { tag: [tags.operator, tags.punctuation, tags.bracket], color: "#57534e" },
  { tag: [tags.heading], color: "#1c1917", fontWeight: "600" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "600" },
  { tag: [tags.link, tags.url], color: "#1d4ed8", textDecoration: "underline" },
  { tag: [tags.invalid], color: "#dc2626" },
]);

function buildThemeExtension(
  theme: "dark" | "light",
  fontSize: number,
  lineHeight: number,
  paddingTop: number,
  paddingBottom: number,
): Extension {
  const isDark = theme === "dark";
  const bg = isDark ? "#1a1918" : "#f3f2ef";
  const fg = isDark ? "#e4e2df" : "#1c1917";
  const gutterFg = isDark ? "#5a5754" : "#b2aba3";
  const gutterActiveFg = isDark ? "#918e89" : "#57534e";
  const activeLineBg = isDark ? "#222120" : "#eae8e4";
  const selectionBg = isDark ? "#c4c0b840" : "#44403c25";
  const selectionMatchBg = isDark ? "#c4c0b820" : "#44403c12";
  const searchMatchBg = isDark ? "#d4a24e35" : "#d9770630";
  const searchSelectedBg = isDark ? "#d4a24e66" : "#d9770655";
  const bracketBg = isDark ? "#c4c0b820" : "#44403c15";
  const bracketBorder = isDark ? "#c4c0b855" : "#44403c55";
  const panelBg = isDark ? "#222120" : "#eae8e4";
  const panelBorder = isDark ? "#333231" : "#dbd8d3";
  const scrollThumb = isDark ? "#43423f55" : "#c9c5bf55";
  const scrollThumbHover = isDark ? "#43423f99" : "#c9c5bf99";

  return [
    EditorView.theme(
      {
        "&": {
          height: "100%",
          width: "100%",
          backgroundColor: bg,
          color: fg,
          fontFamily: '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
          fontSize: `${fontSize}px`,
        },
        "&.cm-focused": {
          outline: "none",
        },
        ".cm-scroller": {
          overflow: "auto",
          fontFamily: "inherit",
          lineHeight: `${lineHeight}px`,
          scrollbarColor: `${scrollThumb} transparent`,
        },
        ".cm-scroller::-webkit-scrollbar": {
          width: "8px",
          height: "8px",
        },
        ".cm-scroller::-webkit-scrollbar-thumb": {
          backgroundColor: scrollThumb,
          borderRadius: "4px",
        },
        ".cm-scroller::-webkit-scrollbar-thumb:hover": {
          backgroundColor: scrollThumbHover,
        },
        ".cm-content": {
          caretColor: fg,
          paddingTop: `${paddingTop}px`,
          paddingBottom: `${paddingBottom}px`,
          paddingRight: "16px",
        },
        ".cm-line": {
          paddingLeft: "8px",
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: fg,
        },
        "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
          backgroundColor: selectionBg,
        },
        ".cm-selectionMatch": {
          backgroundColor: selectionMatchBg,
        },
        ".cm-searchMatch": {
          backgroundColor: searchMatchBg,
          borderRadius: "2px",
        },
        ".cm-searchMatch.cm-searchMatch-selected": {
          backgroundColor: searchSelectedBg,
        },
        ".cm-activeLine": {
          backgroundColor: "transparent",
        },
        ".cm-gutters": {
          backgroundColor: bg,
          color: gutterFg,
          border: "none",
          paddingLeft: "6px",
          paddingRight: "4px",
          userSelect: "none",
        },
        ".cm-lineNumbers .cm-gutterElement": {
          minWidth: "2.4em",
          paddingLeft: "4px",
          paddingRight: "6px",
        },
        ".cm-activeLineGutter": {
          backgroundColor: activeLineBg,
          color: gutterActiveFg,
        },
        "&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket": {
          backgroundColor: bracketBg,
          outline: `1px solid ${bracketBorder}`,
          borderRadius: "2px",
        },
        ".cm-panels": {
          backgroundColor: panelBg,
          color: fg,
          borderColor: panelBorder,
          fontFamily: "var(--font-sans, system-ui, sans-serif)",
          fontSize: "12px",
        },
        ".cm-panels.cm-panels-top": {
          borderBottom: `1px solid ${panelBorder}`,
        },
        ".cm-panels.cm-panels-bottom": {
          borderTop: `1px solid ${panelBorder}`,
        },
        ".cm-search": {
          padding: "6px 10px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: "6px",
        },
        ".cm-textfield": {
          backgroundColor: bg,
          color: fg,
          border: `1px solid ${panelBorder}`,
          borderRadius: "5px",
          padding: "2px 6px",
          outline: "none",
        },
        ".cm-button": {
          backgroundImage: "none",
          backgroundColor: bg,
          color: fg,
          border: `1px solid ${panelBorder}`,
          borderRadius: "5px",
          padding: "2px 8px",
          cursor: "pointer",
        },
        ".cm-button:hover": {
          backgroundColor: activeLineBg,
        },
      },
      { dark: isDark },
    ),
    syntaxHighlighting(isDark ? darkHighlight : lightHighlight),
  ];
}

async function loadLanguageExtension(language: string): Promise<Extension> {
  switch (language) {
    case "typescript": {
      const m = await import("@codemirror/lang-javascript");
      return m.javascript({ typescript: true, jsx: true });
    }
    case "javascript": {
      const m = await import("@codemirror/lang-javascript");
      return m.javascript({ jsx: true });
    }
    case "json": {
      const m = await import("@codemirror/lang-json");
      return m.json();
    }
    case "css":
    case "scss":
    case "less": {
      const m = await import("@codemirror/lang-css");
      return m.css();
    }
    case "html": {
      const m = await import("@codemirror/lang-html");
      return m.html();
    }
    case "markdown": {
      const m = await import("@codemirror/lang-markdown");
      return m.markdown();
    }
    case "python": {
      const m = await import("@codemirror/lang-python");
      return m.python();
    }
    case "rust": {
      const m = await import("@codemirror/lang-rust");
      return m.rust();
    }
    case "go": {
      const m = await import("@codemirror/lang-go");
      return m.go();
    }
    case "yaml": {
      const m = await import("@codemirror/lang-yaml");
      return m.yaml();
    }
    case "xml": {
      const m = await import("@codemirror/lang-xml");
      return m.xml();
    }
    case "sql": {
      const m = await import("@codemirror/lang-sql");
      return m.sql();
    }
    case "java": {
      const m = await import("@codemirror/lang-java");
      return m.java();
    }
    case "c":
    case "cpp": {
      const m = await import("@codemirror/lang-cpp");
      return m.cpp();
    }
    case "php": {
      const m = await import("@codemirror/lang-php");
      return m.php();
    }
    case "shell": {
      const m = await import("@codemirror/legacy-modes/mode/shell");
      return StreamLanguage.define(m.shell);
    }
    case "ruby": {
      const m = await import("@codemirror/legacy-modes/mode/ruby");
      return StreamLanguage.define(m.ruby);
    }
    case "ini": {
      const m = await import("@codemirror/legacy-modes/mode/toml");
      return StreamLanguage.define(m.toml);
    }
    case "swift": {
      const m = await import("@codemirror/legacy-modes/mode/swift");
      return StreamLanguage.define(m.swift);
    }
    case "kotlin": {
      const m = await import("@codemirror/legacy-modes/mode/clike");
      return StreamLanguage.define(m.kotlin);
    }
    case "csharp": {
      const m = await import("@codemirror/legacy-modes/mode/clike");
      return StreamLanguage.define(m.csharp);
    }
    default:
      return [];
  }
}

const externalSyncAnnotation = Annotation.define<boolean>();

export function detectLineSeparator(text: string): "\r\n" | "\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function normalizeForCodeMirror(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function serializeDocWithLineSeparator(
  docText: string,
  eol: "\r\n" | "\n",
): string {
  return eol === "\r\n" ? docText.replace(/\n/g, "\r\n") : docText;
}

/**
 * Computes the minimal single-span replacement transforming `prev` into `next`
 * using common prefix/suffix trimming so external disk reloads preserve cursor
 * and scroll positions outside the edited region.
 */
export function computeMinimalTextChange(
  prev: string,
  next: string,
): { from: number; to: number; insert: string } | null {
  if (prev === next) return null;
  const minLen = Math.min(prev.length, next.length);
  let start = 0;
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) {
    start += 1;
  }
  let prevEnd = prev.length;
  let nextEnd = next.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prev.charCodeAt(prevEnd - 1) === next.charCodeAt(nextEnd - 1)
  ) {
    prevEnd -= 1;
    nextEnd -= 1;
  }
  return {
    from: start,
    to: prevEnd,
    insert: next.slice(start, nextEnd),
  };
}

export default function CodeMirrorEditor({
  path,
  value,
  language,
  theme,
  readOnly = false,
  wordWrap = false,
  fontSize = 13,
  lineHeight = 20,
  paddingTop = 12,
  paddingBottom = 12,
  onChange,
  onSave,
  onReady,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const latestValueRef = useRef(value);
  latestValueRef.current = value;
  const lineSepRef = useRef<"\r\n" | "\n">(detectLineSeparator(value));

  const compartmentsRef = useRef({
    language: new Compartment(),
    theme: new Compartment(),
    readOnly: new Compartment(),
    wrap: new Compartment(),
  });

  // Mount/recreate EditorView when `path` changes so each file starts with
  // a fresh document and isolated undo history.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const compartments = compartmentsRef.current;

    const initialDoc = latestValueRef.current;
    const lineSep = detectLineSeparator(initialDoc);
    lineSepRef.current = lineSep;
    const state = EditorState.create({
      doc: normalizeForCodeMirror(initialDoc),
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        rectangularSelection(),
        crosshairCursor(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        EditorState.tabSize.of(2),
        keymap.of([
          {
            key: "Mod-s",
            run: () => {
              onSaveRef.current?.();
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.every((tr) => tr.annotation(externalSyncAnnotation))
          ) {
            onChangeRef.current?.(
              serializeDocWithLineSeparator(update.state.doc.toString(), lineSepRef.current),
            );
          }
        }),
        compartments.language.of([]),
        compartments.theme.of(
          buildThemeExtension(theme, fontSize, lineHeight, paddingTop, paddingBottom),
        ),
        compartments.readOnly.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        compartments.wrap.of(wordWrap ? EditorView.lineWrapping : []),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    const handle: CodeEditorHandle = {
      revealLine(line: number) {
        const clamped = Math.min(Math.max(1, Math.floor(line)), view.state.doc.lines);
        const info = view.state.doc.line(clamped);
        view.dispatch({
          selection: { anchor: info.from, head: info.to },
          effects: EditorView.scrollIntoView(info.from, { y: "center" }),
        });
        view.focus();
      },
      focus() {
        view.focus();
      },
    };
    onReadyRef.current?.(handle);

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Re-create only when switching to a different file path.
    // Theme, readOnly, wrap, language, and external doc updates reconfigure in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // Dynamically load and apply language grammar on demand.
  useEffect(() => {
    let cancelled = false;
    void loadLanguageExtension(language)
      .then((ext) => {
        if (cancelled) return;
        const view = viewRef.current;
        if (!view) return;
        view.dispatch({
          effects: compartmentsRef.current.language.reconfigure(ext),
        });
      })
      .catch(() => {
        // Grammar load failed — keep plain text rendering.
      });
    return () => {
      cancelled = true;
    };
  }, [path, language]);

  // Reconfigure theme / typography in place without recreating the editor.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compartmentsRef.current.theme.reconfigure(
        buildThemeExtension(theme, fontSize, lineHeight, paddingTop, paddingBottom),
      ),
    });
  }, [theme, fontSize, lineHeight, paddingTop, paddingBottom]);

  // Reconfigure readOnly in place.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compartmentsRef.current.readOnly.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // Reconfigure wordWrap in place.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: compartmentsRef.current.wrap.reconfigure(
        wordWrap ? EditorView.lineWrapping : [],
      ),
    });
  }, [wordWrap]);

  // Sync external document updates (e.g., file reloaded on disk) via a minimal
  // diff marked non-undoable while preserving cursor & scroll position.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    lineSepRef.current = detectLineSeparator(value);
    const current = view.state.doc.toString();
    const normalized = normalizeForCodeMirror(value);
    const diff = computeMinimalTextChange(current, normalized);
    if (!diff) return;
    const scroll = view.scrollSnapshot();
    view.dispatch({
      changes: diff,
      annotations: [
        Transaction.addToHistory.of(false),
        externalSyncAnnotation.of(true),
      ],
      effects: scroll,
    });
  }, [value]);

  return <div ref={hostRef} className="h-full w-full overflow-hidden" />;
}
