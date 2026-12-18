import { lazy } from "react";

export interface CodeEditorHandle {
  revealLine(line: number): void;
  focus(): void;
}

export interface CodeEditorProps {
  path: string;
  value: string;
  language: string;
  theme: "dark" | "light";
  readOnly?: boolean;
  wordWrap?: boolean;
  fontSize?: number;
  lineHeight?: number;
  paddingTop?: number;
  paddingBottom?: number;
  onChange?: (value: string) => void;
  onSave?: () => void;
  onReady?: (handle: CodeEditorHandle) => void;
}

/**
 * CodeMirror 6 editor, loaded on first use so cold start pays zero editor cost.
 * Each language grammar is also dynamically imported on demand.
 */
export const CodeEditor = lazy(() => import("./CodeMirrorEditor"));

export function guessLanguage(path: string): string {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot === -1) return "plaintext";
  const ext = lower.slice(dot + 1);
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    json: "json",
    jsonc: "json",
    css: "css",
    scss: "scss",
    less: "less",
    html: "html",
    htm: "html",
    md: "markdown",
    markdown: "markdown",
    mdx: "markdown",
    py: "python",
    rs: "rust",
    go: "go",
    rb: "ruby",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    yml: "yaml",
    yaml: "yaml",
    toml: "ini",
    ini: "ini",
    xml: "xml",
    svg: "xml",
    sql: "sql",
    java: "java",
    kt: "kotlin",
    swift: "swift",
    c: "c",
    h: "c",
    cpp: "cpp",
    cc: "cpp",
    hpp: "cpp",
    cs: "csharp",
    php: "php",
  };
  return map[ext] ?? "plaintext";
}
