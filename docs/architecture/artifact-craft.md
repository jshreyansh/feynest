# Artifact Craft Engine, Design Boards, and Type-Aware Exports

Status: **Frozen architecture spec (22 Dec 2026)**
Execution order: **#1 (Mac-first)**
Companion spec: [workdesk-links-and-schedules.md](./workdesk-links-and-schedules.md)
Baseline contract: [artifacts.md](./artifacts.md), [platform-boundary.md](./platform-boundary.md)

## 1. Goals and Non-Goals

Feynest artifacts live as plain folders (`<folder>/artifacts/<slug>/` with `artifact.json`) served offline under `feynest-artifact://<key>/` in a dedicated sandboxed Electron session (`persist:feynest-artifacts`). Today's artifacts look rough because agents have no offline typography/token kit, no Design Board format, no format-specific exports, and no honest automated visual/structural check.

### Goals
1. **Offline Craft Kit v1 (`/__feynest/kit/v1/`)**: Every agent-built artifact gets local Geist Sans/Mono fonts, Feynest Quiet Surface tokens synced from `docs/design-system/tokens.json`, Lucide icons, Preact + htm, Vega-Lite and Mermaid themes, a real Feynest UI specimen bundle, and a tiny `boot.js` theme/state harness under `offlineCsp`.
2. **Honest Automated Verification (`check_artifact`)**: Agents verify their own work before showing it to the user across dark/light themes, desktop/phone/tile viewports, declared interactive states, console/layout errors, and deterministic craft rules.
3. **Design Boards (`kind: "board"`, `entry: "board.json"`)**: A first-class Figma/Claude Design Board-inspired canvas artifact composed of modular HTML/CSS artboards (`artboards/*.html` + shared `tokens.css`), prototype flow arrows, live CSS-variable Tweaks sliders, and pinpoint comments that send structured feedback back to the workdesk agent.
4. **Type-Aware Export Menus**: Format-appropriate exports in `ArtifactFullView.tsx` backed by narrow main-process IPC (`electron/artifact-export.ts`), including `.docx`, editable `.pptx`, vector `.pdf`, `.svg`, `@2x .png`, size-checked one-file `.html`, and `.feynest` bundles.
5. **Preserve Calm Navigation**: Zero new Mac Left Rail icons. Add a 7th filter pill (`Design boards`) in `ArtifactsView.tsx` (data tables and CSV stay under `Charts & data`).

### Explicit Non-Goals (Deferred)
- **Interactive/scrollable mobile artifact viewing on iPhone** is explicitly deferred to a dedicated follow-up after the Mac Artifact Craft Engine ships. On iPhone today, new Design Boards appear inside the existing 2-column `ArtifactsGalleryView` (`mobile/app/src/ui/workdesk/WorkdeskHubSheets.tsx`) and open in `ArtifactDetailView` with a Mac-rendered static PNG preview (`Refresh` + `Open published artifact`).
- **Agent-triggered publishing** remains forbidden. Publishing an artifact off the Mac stays strictly a human click.

---

## 2. Platform Boundary and Sandbox Rules

Per `docs/architecture/platform-boundary.md` and `electron/artifact-sandbox.ts`:
- React and renderer code never import `electron`, `ipcRenderer`, or Node built-ins. Every new capability (verification, export, Design Board comment handoff) reaches React only via narrow, validated IPC channels on `window.feynest.artifacts` (`electron/artifacts-ipc.ts`, `electron/preload.ts`, `src/types/index.ts`).
- Every artifact page runs in `ARTIFACT_PARTITION` (`persist:feynest-artifacts`) with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, no preload, and `offlineCsp(key)` unless the human explicitly toggled `allowInternet` on a local artifact.
- All kit assets live under `VIEWER_PREFIX` (`/__feynest/`), served from the app bundle by `handleArtifactRequest` in `electron/artifacts.ts`. Artifacts never reach CDNs or arbitrary host paths.

---

## 3. Honest Verification (`boot.js` + `check_artifact`)

### 3.1 `boot.js` (`/__feynest/kit/v1/boot.js`)
A lightweight, zero-dependency helper script served under `VIEWER_PREFIX` and automatically available to built-in viewers and custom HTML artifacts:
- **Theme sync**: Reads `?theme=dark|light` from `location.search` and applies `document.documentElement.dataset.theme` + `color-scheme` synchronously before first paint (also supports `window.__feynestSetTheme(theme)` for live switching).
- **State registry**: Artifacts can declare interactive states (tabs, modals, device views, empty states) via `window.__feynestStates` or `[data-fx-state]` / hash `#state=<id>` so `check_artifact` can enumerate and navigate to every state instead of only screenshotting tab 1.
- **Ready contract**: Sets `document.documentElement.dataset.ready = "1"` once fonts (`document.fonts.ready`), images, and initial render settle, or `"error"` with the captured error message.
- **Runtime error buffer**: Captures uncaught `error`, `unhandledrejection`, and `console.error` entries into `window.__feynestErrors` for `check_artifact` to inspect without needing DevTools open.
- **Theme response probe**: Records whether background/foreground computed colors actually changed between `?theme=dark` and `?theme=light` so `check_artifact` flags artifacts that ignore light mode instead of silently returning a dark screenshot.

### 3.2 `check_artifact` (MCP Tool + Main-Process Service)
- **Files**: `electron/artifact-check.ts`, wired into `electron/artifact-tools.ts`, `electron/api-server.ts` (`/terminal/:id/artifact/check`), `feynest-bridge/src/mcp-server.ts`, and narrow renderer IPC `artifacts:check` in `electron/artifacts-ipc.ts`.
- **Single-queue offscreen execution**: Runs in the same sandboxed `ARTIFACT_PARTITION` session used by `electron/artifact-capture.ts`, serialized so memory stays bounded.
- **Default viewport & state matrix**:
  - `1440x900` dark (desktop)
  - `1440x900` light (desktop, verifies theme response)
  - `390x844` dark (phone)
  - `640x400` dark (canvas tile crop)
  - Plus up to 6 declared `#state=<id>` views when present (or requested via `states` parameter).
- **Deterministic checks (P0 / P1 / Info)**:
  - **P0 (blocking quality failures)**:
    - Uncaught JS runtime errors or `console.error` messages
    - Failed local asset loads / broken images (`img.complete && img.naturalWidth === 0`)
    - Horizontal page overflow at 1440px or 390px (`scrollWidth > clientWidth + 2`)
    - Blank/empty render (`ready !== "1"` or empty text + zero visible elements)
    - Forbidden modal traps (`alert(`, `confirm(`, `prompt(` in artifact HTML/JS)
    - Requested light theme ignored (identical root background/text luminance between dark and light captures when `checkLight: true`)
  - **P1 (craft & readability warnings)**:
    - Micro-typography overuse (`> 40%` of text nodes below `12px`, or body copy below `13px`)
    - Missing loaded custom font when Geist or kit font was expected (`document.fonts` check)
    - Raw unstyled `<select>` or excessive inconsistent border-radius proliferation (`> 6` distinct radii on interactive/card surfaces)
    - Low-contrast text on sampled headings/body elements (WCAG AA `< 4.5:1` for body, `< 3:1` for large text)
    - Blocked external CDN/network requests when `allowInternet` is off
    - Vendored offline aesthetic checks (`pbakaus/impeccable` heuristics adapted for offline DOM inspection)
- **Contact sheet output**: Composites captured viewports into one crisp PNG contact sheet (returned as MCP image content alongside structured JSON report with `pass`, `p0`, `p1`, `states`, `metrics`, and `summary`).
- **Draft indicator (non-blocking)**: Artifacts store an optional `lastCheck` summary in `.versions/check.json` (or manifest metadata). Unchecked artifacts show a subtle non-blocking `Draft` pill in `ArtifactFullView.tsx` until a passing check runs.
- **Optional second-vendor blind visual review**: When requested, the Manager or user can hand the contact sheet to a different agent CLI (e.g., Codex reviewing Claude's artifact) without leaking authoring context.

---

## 4. Offline Craft Kit v1 (`/__feynest/kit/v1/`)

Built at Vite/esbuild build time (`vite.config.ts`) into `dist-electron/artifact-kit/v1/` and served via `handleArtifactRequest` under `feynest-artifact://<key>/__feynest/kit/v1/*` with `cache-control: max-age=3600` and the artifact's CSP:

| Asset Path | Contents | Purpose |
| --- | --- | --- |
| `/__feynest/kit/v1/boot.js` | Theme sync, state registry, error collector, ready signal | Consistent rendering and honest `check_artifact` |
| `/__feynest/kit/v1/tokens.css` | Quiet Surface Tier 2 semantic tokens generated from `docs/design-system/tokens.json` + `@font-face` for Geist Sans & Geist Mono | Zero system-font fallback, 1:1 Feynest aesthetic |
| `/__feynest/kit/v1/fonts/*` | Local `.woff2` files from installed `geist` package (plus curated open-license display/serif pair validated in Step 1 spikes) | Crisp offline typography |
| `/__feynest/kit/v1/base.css` | Clean editorial reset, type ramp, cards, tables, buttons, pills, scrollbars, print rules | High baseline floor without forcing one layout |
| `/__feynest/kit/v1/preact.js` | Bundled Preact + htm ESM | Fast interactive apps without build steps |
| `/__feynest/kit/v1/icons.js` | Curated Lucide icon helper ESM | Crisp consistent icons offline |
| `/__feynest/kit/v1/charts.js` | Bundled Vega-Lite (or ECharts pending Step 1 blind spike) + Feynest dark/light theme | Publication-grade data visuals |
| `/__feynest/kit/v1/mermaid.js` | Bundled Mermaid + Feynest theme | Clean offline diagrams |
| `/__feynest/kit/v1/feynest-ui.js` | Real Feynest UI specimen primitives compiled from `src/` | Accurate product mockups instead of hand-drawn divs |

### `artifact_craft` MCP Tool & Manifest `intent`
- `shared/artifacts.ts`: Extend `ArtifactManifest` with optional `intent?: string` (brief one-line purpose: audience, tone, key takeaway) and optional `checkedVersion?: number`.
- `artifact_craft` MCP tool: Returns a compact, task-tailored craft brief (available `/__feynest/kit/v1/` paths, layout rules for the requested `kind`, anti-patterns to avoid, and `check_artifact` invocation instructions) so agents do not bloat every session's base system prompt.

---

## 5. Upgraded Built-In Viewers & Design Boards

### 5.1 Upgraded Markdown & Slides Viewers
- `src/artifact-viewers/markdown.ts`: Typography scale from `tokens.css`, clean table formatting, sticky outline TOC for long docs, syntax highlighting (Shiki or lightweight offline highlighter evaluated in Step 1 spike), print-ready pagination for PDF export.
- `src/artifact-viewers/slides.ts`: True 16:9 stage scaling, keyboard/click navigation, slide overview grid, speaker-notes toggle, print-one-slide-per-page CSS for PDF export.

### 5.2 Design Boards (`kind: "board"`, `entry: "board.json"`)
- **Manifest**: Add `"board"` to `ARTIFACT_KINDS` in `shared/artifacts.ts`, add `boards: ["board"]` as the 7th entry in `KIND_GROUPS`, and route `board.json` to `viewerFor(entry) === "board"`.
- **On-disk structure**:
  ```
  <folder>/artifacts/<slug>/
    artifact.json          (kind: "board", entry: "board.json")
    board.json             (artboards, flow connectors, tweaks schema)
    tokens.css             (shared CSS custom properties)
    artboards/
      desktop-hero.html
      mobile-card.html
      social-og.html
    media/                 (optional images)
  ```
- **`board.json` schema (`feynest/board/v1`)**:
  - `schema`: `"feynest/board/v1"`
  - `theme`: `"dark" | "light"` (default board canvas backdrop)
  - `tokensFile`: `"tokens.css"`
  - `tweaks`: array of `{ var: "--radius", label: "Corner radius", kind: "range" | "color" | "select", min?, max?, unit?, options?, value }`
  - `artboards`: array of `{ id, title, file, x, y, width, height, frame?: "none" | "desktop" | "iphone" | "card" }`
  - `flows`: array of `{ from: artboardId, to: artboardId, label? }`
- **Viewer (`src/artifact-viewers/board.ts`)**:
  - Infinite pan/zoom canvas (drag to pan, Cmd/Ctrl+wheel or pinch to zoom, `+`/`-`/`Fit` toolbar, dot grid synced to zoom).
  - Each artboard renders inside a sandboxed same-origin iframe or isolated container sharing `tokens.css`.
  - **Live Tweaks panel**: Sliders, color swatches, and theme toggles update CSS custom properties across all artboards live and can persist back via narrow IPC.
  - **Pinpoint comments**: Comment mode drops numbered pins `(artboardId, xPct, yPct, text)`. Clicking `Send to <Agent>` posts a structured handoff payload (artifact id, folder path, artboard file, coordinates, current tweak overrides, comment text) to the active workdesk chat via `window.feynest.artifacts.handoffComment`.

---

## 6. Type-Aware Export Menu

In `src/artifacts/ArtifactFullView.tsx`, add a clean `Export ▾` dropdown whose items adapt to `manifest.kind` / `viewerFor(manifest.entry)`. All disk writes go through narrow main-process IPC (`artifacts:export` in `electron/artifacts-ipc.ts` -> `electron/artifact-export.ts`, using Electron's native `dialog.showSaveDialog`):

| Artifact Group | Export Formats | Main-Process Implementation |
| --- | --- | --- |
| **Design boards** | PNG per artboard (`1x`/`2x`), PDF (one artboard/page), Clickable HTML prototype, HTML+CSS ZIP, Hand off to agent | Offscreen `BrowserWindow` per artboard, `webContents.printToPDF`, HTML linker, `adm-zip`, workdesk chat handoff |
| **Pages & apps** | One-file HTML (assets inlined + size check), PDF, Full-page PNG, `.feynest` bundle | Asset inliner with size preview, `printToPDF`, offscreen full-height capture, `adm-zip` bundle |
| **Docs** | Word (`.docx`), PDF, Markdown (`.md`), One-file HTML | Markdown AST -> `docx` (`docx-js`) with real headings/tables/code blocks, `printToPDF`, file copy, inliner |
| **Charts & data** | Vector SVG, PNG (`2x`), PDF, Source (`.json`/`.mmd`/`.csv`) | Viewer SVG extraction, `2x` offscreen capture, `printToPDF`, source copy |
| **Slides** | PowerPoint (`.pptx`, editable text), PDF (one slide/page), PNG per slide, One-file HTML | Slide AST -> `pptxgenjs`, `printToPDF` with `@page` landscape, per-slide capture, self-contained HTML player |
| **Media / 3D** | Original files, ZIP, `.feynest` bundle | File copy, `adm-zip` |

---

## 7. Phased Implementation & Verification Gate

1. **Step 1 (Honest Looking & Spikes)**: Ship `boot.js`, `check_artifact` (MCP + IPC + tests), and run offline verification spikes for `docx`, `pptxgenjs`, Vega-Lite vs ECharts, Shiki, open-license fonts, and vendored `impeccable` rules under `offlineCsp`.
2. **Step 2 (Offline Kit v1 & Upgraded Viewers)**: Build and serve `/__feynest/kit/v1/`, extend `parseManifest` (`intent`, `checkedVersion`), add `artifact_craft` MCP tool, upgrade `markdown.ts` and `slides.ts`.
3. **Step 3 (Design Boards & Type-Aware Exports)**: Add `kind: "board"`, `src/artifact-viewers/board.ts`, 7th Mac filter pill, `electron/artifact-export.ts`, and `ArtifactFullView.tsx` export menu.
4. **Step 4 (Feynest Specimen & 30-Artifact Blind Test)**: Compile real Feynest UI components into `feynest-ui.js`; run 30-artifact blind comparison (15 pre-kit vs 15 post-kit across pages, docs, charts, slides, boards) with release gate `>= 12/15` wins and `0` P0 defects.
