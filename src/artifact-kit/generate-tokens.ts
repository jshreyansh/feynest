import fs from "fs";
import path from "path";

/**
 * Generates `/__feynest/kit/v1/tokens.css` directly from `docs/design-system/tokens.json`
 * so every offline artifact shares Feynest's Quiet Surface semantic palette (dark & light)
 * and local `@font-face` declarations for Geist Sans and Geist Mono with zero drift.
 */

interface TokenLeaf {
  $value: string | number;
  $type?: string;
}

function camelToKebab(str: string): string {
  return str.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function lookupPath(root: Record<string, any>, dotted: string): unknown {
  let cur: any = root;
  for (const part of dotted.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur && typeof cur === "object" && "$value" in cur ? cur.$value : cur;
}

function resolveValue(root: Record<string, any>, raw: string | number): string {
  const s = String(raw);
  return s.replace(/\{([^}]+)\}/g, (_match, ref: string) => {
    const val = lookupPath(root, ref.trim());
    return val !== undefined ? resolveValue(root, val as string | number) : _match;
  });
}

function emitBlock(
  root: Record<string, any>,
  entries: Record<string, TokenLeaf>,
  prefix = "",
): string[] {
  const lines: string[] = [];
  for (const [key, leaf] of Object.entries(entries)) {
    if (!leaf || typeof leaf !== "object" || !("$value" in leaf)) continue;
    const varName = `--${prefix}${camelToKebab(key)}`;
    lines.push(`  ${varName}: ${resolveValue(root, leaf.$value)};`);
  }
  return lines;
}

export function generateKitTokensCss(tokensJsonPath: string): string {
  const tokens = JSON.parse(fs.readFileSync(tokensJsonPath, "utf8")) as Record<string, any>;

  const fontFaces = `/* Generated from docs/design-system/tokens.json - Feynest Artifact Craft Kit v1 */
@font-face {
  font-family: "Geist Sans";
  src: url("/__feynest/kit/v1/fonts/Geist-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Geist Sans";
  src: url("/__feynest/kit/v1/fonts/Geist-Italic.woff2") format("woff2");
  font-weight: 100 900;
  font-style: italic;
  font-display: swap;
}
@font-face {
  font-family: "Geist Mono";
  src: url("/__feynest/kit/v1/fonts/GeistMono-Variable.woff2") format("woff2");
  font-weight: 100 900;
  font-style: normal;
  font-display: swap;
}
@font-face {
  font-family: "Geist Mono";
  src: url("/__feynest/kit/v1/fonts/GeistMono-Italic.woff2") format("woff2");
  font-weight: 100 900;
  font-style: italic;
  font-display: swap;
}`;

  const primitiveLines: string[] = [
    `  --font-sans: ${resolveValue(tokens, tokens.primitive.typography.fontSans.$value)};`,
    `  --font-mono: ${resolveValue(tokens, tokens.primitive.typography.fontMono.$value)};`,
    ...emitBlock(tokens, tokens.primitive.radius, "radius-"),
    ...emitBlock(tokens, tokens.primitive.spacing, "space-"),
    ...emitBlock(tokens, tokens.primitive.motion.duration, "dur-"),
    ...emitBlock(tokens, tokens.primitive.motion.easing, "ease-"),
  ];

  const darkLines = emitBlock(tokens, tokens.semantic.dark);
  const lightLines = emitBlock(tokens, tokens.semantic.light);

  return [
    fontFaces,
    "",
    ":root {",
    "  color-scheme: dark;",
    ...primitiveLines,
    ...darkLines,
    "}",
    "",
    'html[data-theme="light"] {',
    "  color-scheme: light;",
    ...lightLines,
    "}",
    "",
  ].join("\n");
}

export function copyKitFonts(repoRoot: string, outFontsDir: string): void {
  fs.mkdirSync(outFontsDir, { recursive: true });
  const pairs: Array<[string, string]> = [
    ["node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2", "Geist-Variable.woff2"],
    ["node_modules/geist/dist/fonts/geist-sans/Geist-Italic[wght].woff2", "Geist-Italic.woff2"],
    ["node_modules/geist/dist/fonts/geist-mono/GeistMono-Variable.woff2", "GeistMono-Variable.woff2"],
    ["node_modules/geist/dist/fonts/geist-mono/GeistMono-Italic[wght].woff2", "GeistMono-Italic.woff2"],
  ];
  for (const [srcRel, destName] of pairs) {
    const src = path.resolve(repoRoot, srcRel);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(outFontsDir, destName));
  }
}
