import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Feynest Design System v1.0 (Quiet Surface System) — Executable Guardrails
 *
 * Canonical spec:   docs/design-system/README.md
 * Canonical tokens: docs/design-system/tokens.json (DTCG-style, FROZEN 1.0.0)
 *
 * Converged by Antigravity, Claude, and Codex. Enforces:
 *  1. Frozen tokens.json schema & 1:1 Dark/Light semantic parity
 *  2. 1:1 tokens.json <-> src/index.css value parity (Dark, Light, scale, z-index)
 *  3. WCAG AA contrast gate (>= 4.5:1 text & status-ink on all 5 surfaces & chips;
 *     >= 3.0:1 for --control-border & --focus-ring)
 *  4. Exact-count TypeScript AST ratchets for raw <select> and <input type="checkbox">
 *  5. Feature CSS hardcoded #hex ceiling ratchets
 *  6. Zero bare "Geist" font-family typos in CSS or TSX
 *  7. Zero cross-module .tc-tk-btn borrowing outside src/tasks/
 *  8. Zero undefined var(--...) references (without fallback) in src/ CSS
 *  9. Exact-count ratchet for window.confirm / alert / prompt
 * 10. Zero hardcoded app-wide z-index >= 100 outside --z-* tokens
 * 11. Zero sparkle or starburst icons in src/ or mobile/app/src/
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(REPO_ROOT, "src");
const INDEX_CSS_PATH = path.join(SRC_DIR, "index.css");
const TOKENS_PATH = path.join(REPO_ROOT, "docs/design-system/tokens.json");
const SPEC_PATH = path.join(REPO_ROOT, "docs/design-system/README.md");

function walkFiles(dir: string, exts: string[], out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function rel(filePath: string): string {
  return path.relative(REPO_ROOT, filePath).split(path.sep).join("/");
}

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "");
}

function camelToKebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([a-z])([0-9])/g, "$1-$2")
    .toLowerCase();
}

function normalizeCssValue(v: string): string {
  return v.trim().replace(/\s+/g, " ").replace(/,\s+/g, ", ");
}

function extractCssVarsInBlock(css: string, headerRegex: RegExp): Map<string, string> {
  const vars = new Map<string, string>();
  const stripped = stripCssComments(css);
  const flags = headerRegex.flags.includes("g") ? headerRegex.flags : `${headerRegex.flags}g`;
  const re = new RegExp(headerRegex.source, flags);
  let match: RegExpExecArray | null;
  while ((match = re.exec(stripped)) !== null) {
    let idx = match.index + match[0].length;
    let depth = 1;
    const start = idx;
    while (idx < stripped.length && depth > 0) {
      if (stripped[idx] === "{") depth++;
      else if (stripped[idx] === "}") depth--;
      idx++;
    }
    const body = stripped.slice(start, idx - 1);
    const declRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
    let dm: RegExpExecArray | null;
    while ((dm = declRe.exec(body)) !== null) {
      vars.set(dm[1], normalizeCssValue(dm[2]));
    }
  }
  return vars;
}

function resolveTokenRef(raw: unknown, root: Record<string, any>): string {
  if (typeof raw === "number") return String(raw);
  if (typeof raw !== "string") throw new Error(`Expected string/number token value, got ${typeof raw}`);
  const m = raw.match(/^\{(.+)\}$/);
  if (!m) return raw;
  const parts = m[1].split(".");
  let cur: any = root;
  for (const p of parts) {
    cur = cur?.[p];
  }
  if (!cur || cur.$value === undefined) {
    throw new Error(`Unresolved token reference: ${raw}`);
  }
  return resolveTokenRef(cur.$value, root);
}

// ── WCAG 2.1 Color Math ──────────────────────────────────────────────────────

interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(str: string): RGBA {
  const s = str.trim();
  const hex = s.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const rgba = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] !== undefined ? Number(rgba[4]) : 1,
    };
  }
  throw new Error(`Unsupported color format for contrast check: ${str}`);
}

function compositeOver(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.a + bg.a * (1 - fg.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
    g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
    b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
    a,
  };
}

function relativeLuminance(c: RGBA): number {
  const chan = [c.r, c.g, c.b].map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * chan[0] + 0.7152 * chan[1] + 0.0722 * chan[2];
}

function contrastRatio(fg: RGBA, bg: RGBA): number {
  const flatFg = fg.a < 1 ? compositeOver(fg, bg) : fg;
  const l1 = relativeLuminance(flatFg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ── Exact-Count Ratcheting Legacy Baselines (burned down to ZERO across Waves 1–5!) ──

const LEGACY_RAW_SELECT_COUNTS: Record<string, number> = {};

/** Exempt canonical Checkbox primitive itself in src/components/ui/parts.tsx. */
const LEGACY_RAW_CHECKBOX_COUNTS: Record<string, number> = {};

const LEGACY_WINDOW_DIALOG_COUNTS: Record<string, number> = {
  "src/canvas/DrawingLayer.tsx": 1,
};

/** Max hardcoded hex literal count per pre-existing exempt/canvas CSS file. */
const LEGACY_FEATURE_CSS_HEX_CEILING: Record<string, number> = {
  "src/artifact-viewers/viewer.css": 21,
  "src/board/board.css": 22,
  "src/icons/pebbles/hoverLabel.css": 2,
  "src/notch/notch.css": 29,
};

const LEGACY_BARE_GEIST_FONT_FILES = new Set<string>();

const LEGACY_TASK_BTN_BORROW_FILES = new Set<string>();

/**
 * Golden Opacity Rule allowlist: `.tc-float` glass is ONLY allowed on approved
 * floating navigation chrome, popovers, small menus, and portaled `WirePanel`.
 * Reading and working panes MUST use opaque `.tc-pane` (`--surface-pane`).
 */
const ALLOWED_TC_FLOAT_FILES = new Set([
  "src/board/BoardChrome.tsx",
  "src/canvas/FileTileNode.tsx",
  "src/canvas/WirePanel.tsx",
  "src/components/ContextSizeChip.tsx",
  "src/components/Hub.tsx",
  "src/components/PaneFrame.tsx", // collapsed aside tab only; open pane uses .tc-pane
  "src/components/RulePrompts.tsx",
  "src/toolbar/LeftRail.tsx",
  "src/toolbar/Navigator.tsx",
  "src/toolbar/NodeTray.tsx",
  "src/toolbar/SessionReader.tsx",
  "src/toolbar/TaskControl.tsx",
  "src/toolbar/chat/ChatPlacementMenu.tsx",
  "src/toolbar/chat/ComposerAssist.tsx",
  "src/toolbar/chat/LongRunning.tsx",
  "src/workdesk/WorkdeskTab.tsx", // portaled header action menus + closest(".tc-pane, .tc-float")
]);

/** Runtime CSS variables set dynamically via element.style.setProperty in JS/TS. */
const KNOWN_DYNAMIC_CSS_VARS = new Set([
  "--c",
  "--sw",
  "--left-tree-rail-x",
  "--wd-fade",
  "--composer-sheets-height",
  "--tc-awake-x",
  "--tc-awake-y",
  "--tx",
  "--ty",
  "--scale",
  "--accent-color",
  "--tint",
  "--ring",
  "--row-h",
  "--col-w",
  "--progress",
  "--delay",
  "--size",
  "--offset",
  "--depth",
  "--h",
  "--w",
  "--x",
  "--y",
]);

describe("Feynest Design System v1.0 guardrails", () => {
  it("has a valid frozen tokens.json with 1:1 dark/light semantic parity", () => {
    assert.ok(fs.existsSync(TOKENS_PATH), "docs/design-system/tokens.json must exist");
    assert.ok(fs.existsSync(SPEC_PATH), "docs/design-system/README.md must exist");

    const parsed = JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8"));
    assert.equal(parsed.meta?.version, "1.0.0");
    assert.equal(parsed.meta?.status, "frozen");

    const darkKeys = Object.keys(parsed.semantic?.dark ?? {}).sort();
    const lightKeys = Object.keys(parsed.semantic?.light ?? {}).sort();
    assert.ok(darkKeys.length >= 30, "semantic.dark must define full v1.0 semantic token set");
    assert.deepEqual(darkKeys, lightKeys, "semantic.dark and semantic.light keys must stay in 1:1 parity");

    for (const theme of ["dark", "light"] as const) {
      for (const [key, entry] of Object.entries<any>(parsed.semantic[theme])) {
        assert.ok(entry && typeof entry.$value === "string" && entry.$value.length > 0, `semantic.${theme}.${key} missing $value`);
        assert.ok(entry && typeof entry.$type === "string" && entry.$type.length > 0, `semantic.${theme}.${key} missing $type`);
      }
    }
  });

  it("keeps docs/design-system/tokens.json and src/index.css in 1:1 sync", () => {
    const tokens = JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8"));
    const css = fs.readFileSync(INDEX_CSS_PATH, "utf8");

    const darkVars = extractCssVarsInBlock(css, /:root,\s*\[data-theme="dark"\]\s*\{/);
    const lightVars = extractCssVarsInBlock(css, /\[data-theme="light"\]\s*\{/);
    const rootVars = extractCssVarsInBlock(css, /(?:^|\n):root\s*\{/);
    const themeVars = extractCssVarsInBlock(css, /@theme\s*\{/);

    const mismatches: string[] = [];

    // 1. Semantic Dark & Light tokens
    for (const [theme, map] of [
      ["dark", darkVars],
      ["light", lightVars],
    ] as const) {
      for (const [key, entry] of Object.entries<any>(tokens.semantic[theme])) {
        const cssVar = `--${camelToKebab(key)}`;
        const expected = normalizeCssValue(resolveTokenRef(entry.$value, tokens));
        const actual = map.get(cssVar);
        if (actual !== expected) {
          mismatches.push(`${theme} ${cssVar}: expected "${expected}", got "${actual ?? "<missing>"}"`);
        }
      }
    }

    // 2. Shared scale & motion tokens
    const sharedExpected: Array<[string, string]> = [
      ["--font-sans", resolveTokenRef(tokens.primitive.typography.fontSans.$value, tokens)],
      ["--font-mono", resolveTokenRef(tokens.primitive.typography.fontMono.$value, tokens)],
      ["--opacity-disabled", resolveTokenRef(tokens.primitive.opacity.disabled.$value, tokens)],
      ["--pane-header-height", resolveTokenRef(tokens.component.paneHeaderHeight.$value, tokens)],
      ["--tile-header-height", resolveTokenRef(tokens.component.tileHeaderHeight.$value, tokens)],
      ["--control-sm", resolveTokenRef(tokens.component.controlSm.$value, tokens)],
      ["--control-md", resolveTokenRef(tokens.component.controlMd.$value, tokens)],
      ["--ease-standard", resolveTokenRef(tokens.primitive.motion.easing.standard.$value, tokens)],
      ["--ease-glide", resolveTokenRef(tokens.primitive.motion.easing.glide.$value, tokens)],
    ];

    for (const [k, v] of Object.entries<any>(tokens.primitive.spacing)) {
      sharedExpected.push([`--space-${k}`, resolveTokenRef(v.$value, tokens)]);
    }
    for (const [k, v] of Object.entries<any>(tokens.primitive.radius)) {
      sharedExpected.push([`--radius-${k}`, resolveTokenRef(v.$value, tokens)]);
    }
    for (const [k, v] of Object.entries<any>(tokens.primitive.motion.duration)) {
      const cssVar = `--duration-${k}`;
      const expected = normalizeCssValue(resolveTokenRef(v.$value, tokens));
      if (rootVars.get(cssVar) !== expected) {
        mismatches.push(`:root ${cssVar}: expected "${expected}", got "${rootVars.get(cssVar) ?? "<missing>"}"`);
      }
      if (themeVars.get(cssVar) !== expected) {
        mismatches.push(`@theme ${cssVar}: expected "${expected}", got "${themeVars.get(cssVar) ?? "<missing>"}"`);
      }
    }
    for (const [k, v] of Object.entries<any>(tokens.component.zIndex.app)) {
      sharedExpected.push([`--z-${camelToKebab(k)}`, resolveTokenRef(v.$value, tokens)]);
    }
    for (const [k, v] of Object.entries<any>(tokens.component.zIndex.canvas)) {
      sharedExpected.push([`--z-canvas-${camelToKebab(k)}`, resolveTokenRef(v.$value, tokens)]);
    }

    for (const [cssVar, rawExpected] of sharedExpected) {
      const expected = normalizeCssValue(rawExpected);
      const actual = rootVars.get(cssVar);
      if (actual !== expected) {
        mismatches.push(`:root ${cssVar}: expected "${expected}", got "${actual ?? "<missing>"}"`);
      }
    }

    assert.deepEqual(mismatches, [], `CSS <-> tokens.json drift detected:\n  ${mismatches.join("\n  ")}`);
  });

  it("enforces WCAG AA contrast across all 5 surfaces, soft status chips, and UI controls", () => {
    const tokens = JSON.parse(fs.readFileSync(TOKENS_PATH, "utf8"));
    const failures: string[] = [];

    for (const theme of ["dark", "light"] as const) {
      const sem = tokens.semantic[theme];
      const get = (k: string) => parseColor(resolveTokenRef(sem[k].$value, tokens));

      const surfaces: Array<[string, RGBA]> = [
        ["bg", get("bg")],
        ["surfacePane", get("surfacePane")],
        ["surfaceCard", get("surfaceCard")],
        ["surfaceCardHover", get("surfaceCardHover")],
        ["surfaceInset", get("surfaceInset")],
      ];

      // 1. All readable text & status-ink tokens must pass >= 4.5:1 on all 5 surfaces
      const textTokens = [
        "textPrimary",
        "textSecondary",
        "textMetadata",
        "textMuted",
        "link",
        "statusOkInk",
        "statusWarnInk",
        "statusErrInk",
        "statusInfoInk",
      ];
      for (const tk of textTokens) {
        const fg = get(tk);
        for (const [sName, bg] of surfaces) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 4.5) {
            failures.push(`${theme} ${tk} on ${sName}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }

      // 2. Accent foreground on accent fill >= 4.5:1
      const accentRatio = contrastRatio(get("accentForeground"), get("accent"));
      if (accentRatio < 4.5) {
        failures.push(`${theme} accentForeground on accent: ${accentRatio.toFixed(2)}:1 (< 4.5:1)`);
      }

      // 3. Status ink on composited soft status chip over all 5 surfaces >= 4.5:1
      for (const [inkKey, softKey] of [
        ["statusOkInk", "statusOkSoft"],
        ["statusWarnInk", "statusWarnSoft"],
        ["statusErrInk", "statusErrSoft"],
        ["statusInfoInk", "statusInfoSoft"],
      ] as const) {
        const fg = get(inkKey);
        const soft = get(softKey);
        for (const [sName, base] of surfaces) {
          const chipBg = compositeOver(soft, base);
          const ratio = contrastRatio(fg, chipBg);
          if (ratio < 4.5) {
            failures.push(`${theme} ${inkKey} on ${softKey}/${sName}: ${ratio.toFixed(2)}:1 (< 4.5:1)`);
          }
        }
      }

      // 4. Non-text UI boundaries (--control-border & --focus-ring) >= 3.0:1 on all 5 surfaces
      for (const uiKey of ["controlBorder", "focusRing"] as const) {
        const fg = get(uiKey);
        for (const [sName, bg] of surfaces) {
          const ratio = contrastRatio(fg, bg);
          if (ratio < 3.0) {
            failures.push(`${theme} ${uiKey} on ${sName}: ${ratio.toFixed(2)}:1 (< 3.0:1)`);
          }
        }
      }
    }

    assert.deepEqual(failures, [], `WCAG AA contrast failures:\n  ${failures.join("\n  ")}`);
  });

  it("enforces exact-count AST ratchets for native <select> and <input type=\"checkbox\">", () => {
    const tsxFiles = walkFiles(SRC_DIR, [".tsx"]);
    const actualSelects: Record<string, number> = {};
    const actualCheckboxes: Record<string, number> = {};

    for (const file of tsxFiles) {
      const r = rel(file);
      const source = fs.readFileSync(file, "utf8");
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      let selectCount = 0;
      let checkboxCount = 0;

      const visit = (node: ts.Node) => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const tag = node.tagName.getText(sf);
          if (tag === "select") selectCount++;
          if (tag === "input" && r !== "src/components/ui/parts.tsx") {
            for (const attr of node.attributes.properties) {
              if (ts.isJsxAttribute(attr) && attr.name.getText(sf) === "type" && attr.initializer) {
                const txt = attr.initializer.getText(sf);
                if (txt === '"checkbox"' || txt === "'checkbox'") checkboxCount++;
              }
            }
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);

      if (selectCount > 0) actualSelects[r] = selectCount;
      if (checkboxCount > 0) actualCheckboxes[r] = checkboxCount;
    }

    assert.deepEqual(
      actualSelects,
      LEGACY_RAW_SELECT_COUNTS,
      "Raw <select> AST count changed! Never add new <select> (use Dropdown from parts.tsx); when removing legacy ones, lower LEGACY_RAW_SELECT_COUNTS in the same commit.",
    );
    assert.deepEqual(
      actualCheckboxes,
      LEGACY_RAW_CHECKBOX_COUNTS,
      "Raw checkbox AST count changed! Never add new <input type=\"checkbox\"> (use Switch, Checkbox, or ChoiceRow from parts.tsx); when removing legacy ones, lower LEGACY_RAW_CHECKBOX_COUNTS in the same commit.",
    );
  });

  it("blocks any new hardcoded #hex colors in feature CSS outside src/index.css", () => {
    const cssFiles = walkFiles(SRC_DIR, [".css"]).filter((f) => rel(f) !== "src/index.css");
    const violations: string[] = [];

    for (const file of cssFiles) {
      const r = rel(file);
      const stripped = stripCssComments(fs.readFileSync(file, "utf8"));
      const count = (stripped.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length;
      const ceiling = LEGACY_FEATURE_CSS_HEX_CEILING[r] ?? 0;
      if (count > ceiling) {
        violations.push(`${r}: found ${count} hex color(s), allowed ceiling is ${ceiling}`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Hardcoded hex colors in feature CSS violate Design System v1.0:\n  ${violations.join("\n  ")}`,
    );
  });

  it("blocks bare \"Geist\" font-family typos in CSS and TSX (must be \"Geist Sans\" or \"Geist Mono\")", () => {
    const files = walkFiles(SRC_DIR, [".css", ".tsx"]);
    const violations: string[] = [];

    for (const file of files) {
      const r = rel(file);
      const text = file.endsWith(".css")
        ? stripCssComments(fs.readFileSync(file, "utf8"))
        : fs.readFileSync(file, "utf8");
      if (/["']Geist["']/.test(text) && !LEGACY_BARE_GEIST_FONT_FILES.has(r)) {
        violations.push(r);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Found bare "Geist" font-family (use "Geist Sans" or var(--font-sans)):\n  ${violations.join("\n  ")}`,
    );
  });

  it("blocks new cross-module borrowing of .tc-tk-btn outside src/tasks/", () => {
    const tsxFiles = walkFiles(SRC_DIR, [".tsx"]).filter((f) => !rel(f).startsWith("src/tasks/"));
    const violations: string[] = [];

    for (const file of tsxFiles) {
      const r = rel(file);
      const code = fs.readFileSync(file, "utf8");
      if (/\btc-tk-btn\b/.test(code) && !LEGACY_TASK_BTN_BORROW_FILES.has(r)) {
        violations.push(r);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Cross-module borrowing of .tc-tk-btn found outside src/tasks/ (use Button from parts.tsx):\n  ${violations.join("\n  ")}`,
    );
  });

  it("blocks undefined CSS var(--...) references without fallbacks across src/ stylesheets", () => {
    const cssFiles = walkFiles(SRC_DIR, [".css"]);
    const definedVars = new Set<string>(KNOWN_DYNAMIC_CSS_VARS);

    for (const file of cssFiles) {
      const stripped = stripCssComments(fs.readFileSync(file, "utf8"));
      const defRe = /(--[a-zA-Z0-9_-]+)\s*:/g;
      let dm: RegExpExecArray | null;
      while ((dm = defRe.exec(stripped)) !== null) {
        definedVars.add(dm[1]);
      }
    }

    const undefinedRefs: string[] = [];
    for (const file of cssFiles) {
      const r = rel(file);
      const stripped = stripCssComments(fs.readFileSync(file, "utf8"));
      // Match var(--name) with no comma fallback
      const refRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;
      let rm: RegExpExecArray | null;
      while ((rm = refRe.exec(stripped)) !== null) {
        const name = rm[1];
        if (!definedVars.has(name) && !name.startsWith("--tw-") && !name.startsWith("--xy-")) {
          undefinedRefs.push(`${r}: var(${name})`);
        }
      }
    }

    assert.deepEqual(
      [...new Set(undefinedRefs)],
      [],
      `Undefined CSS custom properties without fallback found:\n  ${[...new Set(undefinedRefs)].join("\n  ")}`,
    );
  });

  it("enforces exact-count AST ratchet for window.confirm / alert / prompt", () => {
    const files = walkFiles(SRC_DIR, [".ts", ".tsx"]);
    const actual: Record<string, number> = {};

    for (const file of files) {
      const r = rel(file);
      const source = fs.readFileSync(file, "utf8");
      const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      let count = 0;
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node)) {
          const expr = node.expression.getText(sf);
          if (/^(window|globalThis)\.(confirm|alert|prompt)$/.test(expr)) count++;
        }
        ts.forEachChild(node, visit);
      };
      visit(sf);
      if (count > 0) actual[r] = count;
    }

    assert.deepEqual(
      actual,
      LEGACY_WINDOW_DIALOG_COUNTS,
      "Native browser dialog count changed! Use ConfirmDialog / confirmAsync instead of window.confirm/alert/prompt.",
    );
  });

  it("blocks hardcoded app-wide z-index >= 100 outside --z-* tokens", () => {
    const files = walkFiles(SRC_DIR, [".css", ".tsx", ".ts"]).filter(
      // chatReplyDelivery.ts injects an in-page badge string inside external webviews.
      (f) => rel(f) !== "src/browser/chatReplyDelivery.ts",
    );
    const violations: string[] = [];

    for (const file of files) {
      const r = rel(file);
      const raw = fs.readFileSync(file, "utf8");
      const text = file.endsWith(".css") ? stripCssComments(raw) : raw;
      const matches = text.match(/z-\[[1-9][0-9]{2,}\]|zIndex:\s*[1-9][0-9]{2,}|z-index:\s*[1-9][0-9]{2,}/g);
      if (matches && matches.length > 0) {
        violations.push(`${r}: ${matches.join(", ")}`);
      }
    }

    assert.deepEqual(
      violations,
      [],
      `Hardcoded app-wide z-index >= 100 found! Use --z-* tokens from src/index.css:\n  ${violations.join("\n  ")}`,
    );
  });

  it("enforces the Golden Opacity Rule allowlist for .tc-float glass", () => {
    const tsxFiles = walkFiles(SRC_DIR, [".tsx"]);
    const unexpected: string[] = [];

    for (const file of tsxFiles) {
      const r = rel(file);
      const code = fs.readFileSync(file, "utf8");
      if (/\btc-float\b/.test(code) && !ALLOWED_TC_FLOAT_FILES.has(r)) {
        unexpected.push(r);
      }
    }

    assert.deepEqual(
      unexpected,
      [],
      `Unexpected .tc-float glass usage outside approved floating chrome (use opaque .tc-pane for reading/working panes):\n  ${unexpected.join("\n  ")}`,
    );
  });

  it("never draws a sparkle or starburst icon on the desktop or the phone", () => {
    const files = [SRC_DIR, path.join(REPO_ROOT, "mobile/app/src")].flatMap((dir) => walkFiles(dir, [".ts", ".tsx", ".css"]));
    const sparkleNameRe = /\bSparkles?(Icon)?\b|\bWandSparkles\b|[\u2726\u2727\u2728]/;
    // Catch hand-coded 4-point sparkle SVG star paths (e.g. M8 1.75l1.6 4.65L14.25 8...)
    const handDrawnSparkleRe = /M8\s+1\.75l1\.6\s+4\.65L14\.25\s+8/;
    const found = files.filter((f) => {
      const content = fs.readFileSync(f, "utf8");
      return sparkleNameRe.test(content) || handDrawnSparkleRe.test(content);
    }).map(rel);
    assert.deepEqual(found, [], "use an icon that says what the control does");
  });

  it("never leaks internal React component names into Dropdown aria-label props", () => {
    const tsxFiles = walkFiles(SRC_DIR, [".tsx"]);
    const leaked: string[] = [];
    const leakedDropdownRe = /<Dropdown\b[^>]*\blabel=\{\s*"(?:[A-Z][A-Za-z0-9]+(?:Settings|Modal|Panel|Dialog|Bar|Chip))\s+/g;
    for (const file of tsxFiles) {
      const content = fs.readFileSync(file, "utf8");
      if (leakedDropdownRe.test(content)) leaked.push(rel(file));
    }
    assert.deepEqual(leaked, [], "Dropdown label props must be human-readable labels, never component+variable identifiers");
  });

  it("keeps one dock above each message box: the old bar and its styles stay gone", () => {
    const files = walkFiles(SRC_DIR, [".ts", ".tsx", ".css"]);
    const old = files.filter((f) => /tc-orch|OrchestrationBar|orchestrationModel/.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(REPO_ROOT, f));
    assert.deepEqual(old, [], "work around a chat belongs in Activity, inside ComposerDock");
    const mounts = (tag: string) => files.flatMap((f) => (fs.readFileSync(f, "utf8").match(new RegExp(`<${tag}(?=[\\s/>])`, "g")) ?? []).map(() => path.relative(SRC_DIR, f))).sort();
    assert.deepEqual(mounts("ComposerDock"), ["toolbar/WorkspaceManagerPill.tsx", "toolbar/chat/SessionChat.tsx"]);
    assert.deepEqual(mounts("Activity"), ["toolbar/chat/ComposerDock.tsx"]);
  });
});
