import { ARTIFACT_KINDS, KIT_PREFIX, type ArtifactKind } from "../shared/artifacts";

/**
 * Compact, task-tailored craft brief served by the `artifact_craft` MCP tool
 * (docs/architecture/artifact-craft.md, section 4).
 *
 * Agents fetch this on demand before building a bespoke artifact so every
 * session's base system prompt stays lean while every artifact ships with
 * offline Geist typography, Quiet Surface dark/light parity, and honest checks.
 */

export interface CraftBrief {
  kitPrefix: string;
  kind: ArtifactKind | "general";
  assets: Array<{ path: string; purpose: string }>;
  rules: string[];
  kindGuidance: string[];
  verification: string[];
  starterHeadHtml: string;
}

const COMMON_ASSETS: Array<{ path: string; purpose: string }> = [
  { path: `/${KIT_PREFIX}tokens.css`, purpose: "Quiet Surface dark/light semantic tokens + local Geist Sans & Geist Mono @font-face" },
  { path: `/${KIT_PREFIX}base.css`, purpose: "Editorial typography reset, .fx-page/.fx-card/.fx-btn/.fx-seg/.fx-chip/.fx-table, print rules" },
  { path: `/${KIT_PREFIX}boot.js`, purpose: "Syncs ?theme=dark|light, exposes #fx-states / #state=<id> navigation, buffers runtime errors for check_artifact" },
  { path: `/${KIT_PREFIX}preact.js`, purpose: "Offline Preact + hooks + htm ESM (import { html, render, useState } from '/__feynest/kit/v1/preact.js')" },
  { path: `/${KIT_PREFIX}feynest-ui.js`, purpose: "Compiled Quiet Surface specimen primitives (Button, StatusChip, Segmented, Switch, SearchInput, PanelHeader, SectionHeader, ListRow, Card, EmptyState, DeviceFrame)" },
  { path: `/${KIT_PREFIX}icons.js`, purpose: "Offline Lucide-style SVG helper (import { iconSvg } from '/__feynest/kit/v1/icons.js')" },
  { path: `/${KIT_PREFIX}charts.js`, purpose: "Offline Vega-Lite renderer with Quiet Surface dark/light preset (renderChart)" },
  { path: `/${KIT_PREFIX}mermaid.js`, purpose: "Offline Mermaid renderer with Quiet Surface dark/light preset (renderDiagram)" },
];

const COMMON_RULES = [
  "Work 100% offline: never load fonts, scripts, CSS, or images from CDNs (Google Fonts, unpkg, jsdelivr). Always use /__feynest/kit/v1/* or local files in media/ and data/.",
  "Always include tokens.css + boot.js so both dark and light (?theme=light) render honestly with Geist Sans and Geist Mono.",
  "Respect hierarchy and readability: body text 14-15px, secondary metadata >= 12px, distinct border radii <= 6, WCAG AA contrast (>= 4.5:1 body, >= 3:1 large text).",
  "Never call alert(), confirm(), or prompt(), and never use raw unstyled <select> elements.",
  "Declare interactive tabs/views via <script type=\"application/json\" id=\"fx-states\">[\"tab-1\",\"tab-2\"]</script> and [data-fx-state=\"...\"] attributes so check_artifact inspects every state.",
  "Keep visual restraint: avoid wrapping every single paragraph in bordered boxes (card soup), and avoid generic hero banners or filler copy.",
];

const KIND_GUIDANCE: Record<string, string[]> = {
  board: [
    "Create a Design Board with entry 'board.json' (schema 'feynest/board/v1'), a shared 'tokens.css', and modular HTML files under 'artboards/*.html'.",
    "Define artboards with (id, title, file, x, y, width, height, frame?: 'none'|'desktop'|'iphone'|'card'), optional prototype flows [{ from, to, label? }], and optional live CSS-variable tweaks [{ var, label, kind: 'range'|'color'|'select', value, min?, max?, unit?, options? }].",
    "Keep each artboard self-contained with /__feynest/kit/v1/tokens.css + ../tokens.css so live Tweaks sliders and dark/light switching update every artboard simultaneously.",
  ],
  page: [
    "Lead with the thesis or recommendation above the fold; keep primary reading width <= 1120px (.fx-page).",
    "Ensure zero horizontal overflow at both 1440px desktop and 390px phone widths.",
    "Include @media print rules (or base.css) so PDF export paginates cleanly without splitting cards.",
  ],
  app: [
    "Import Preact + htm from /__feynest/kit/v1/preact.js instead of writing brittle string-concatenated DOM updates.",
    "Register every primary view or tab in #fx-states so check_artifact verifies each interactive state.",
    "Use .fx-seg for segmented switchers, .fx-btn for actions, and inline status notices instead of browser alerts.",
  ],
  doc: [
    "Prefer plain Markdown (.md) unless interactive controls are genuinely needed; Feynest's built-in markdown viewer applies Geist typography, sticky outline TOC, syntax highlighting, and clean Word/PDF exports.",
    "Use clear H1 -> H2 -> H3 hierarchy and GFM tables for structured comparisons.",
  ],
  report: [
    "Structure around an executive summary first, key metrics (.fx-stat with tabular-nums), evidence tables/charts, and concrete next steps.",
    "Use /__feynest/kit/v1/charts.js for data charts instead of hand-drawn SVG bars when showing multi-series data.",
  ],
  slides: [
    "Use slides.md with --- slide breaks; Feynest's built-in slides viewer provides 16:9 stage scaling, slide overview grid (G), speaker notes (S, via <!-- notes: ... -->), and clean PowerPoint/PDF export.",
    "Keep each slide to one clear takeaway (<= 5 bullets or one visual).",
  ],
  chart: [
    "Prefer a .vl.json Vega-Lite spec for single charts so SVG/PNG/PDF/Source exports work automatically.",
    "For multi-chart dashboards, import renderChart from /__feynest/kit/v1/charts.js.",
  ],
  diagram: [
    "Prefer .mmd Mermaid files for standalone architecture/sequence/state diagrams so vector SVG and PDF exports stay crisp.",
  ],
  gallery: [
    "Place images/videos in media/ and set entry to media/ or the primary media file.",
  ],
  video: [
    "Place the video file in media/ and point entry directly to it for Range-seeking playback.",
  ],
  "3d": [
    "Place the .glb or .gltf model in the artifact folder and set entry to the model path.",
  ],
  mixed: [
    "Organize supporting assets cleanly in media/ and data/, and keep the main entry self-contained via /__feynest/kit/v1/*.",
  ],
};

export function buildCraftBrief(rawKind?: unknown): CraftBrief {
  const kind: ArtifactKind | "general" =
    typeof rawKind === "string" && (ARTIFACT_KINDS as readonly string[]).includes(rawKind)
      ? (rawKind as ArtifactKind)
      : "general";

  return {
    kitPrefix: `/${KIT_PREFIX}`,
    kind,
    assets: COMMON_ASSETS,
    rules: COMMON_RULES,
    kindGuidance: KIND_GUIDANCE[kind] ?? KIND_GUIDANCE.page,
    verification: [
      "After create_artifact or update_artifact, call check_artifact(artifact) before presenting the artifact to the user.",
      "Inspect the returned contact sheet (1440 dark, 1440 light, 390 phone, 640 tile, plus declared states) and fix every P0 issue before finishing.",
      "Pass a concise one-line intent when creating the artifact describing its audience and goal.",
    ],
    starterHeadHtml: [
      `<link rel="stylesheet" href="/${KIT_PREFIX}tokens.css">`,
      `<link rel="stylesheet" href="/${KIT_PREFIX}base.css">`,
      `<script src="/${KIT_PREFIX}boot.js"></script>`,
    ].join("\n"),
  };
}
