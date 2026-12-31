# Feynest Design System v1.0 (Quiet Surface System)

> **Status:** FROZEN (`1.0.0` — converged & signed off by Antigravity, Claude, and Codex; Wave 0 Foundation landed) · **Updated:** 2026-12-21  
> **Reviewed & converged by:** Antigravity, Claude, and Codex  
> **Machine-readable tokens (DTCG-style):** [`docs/design-system/tokens.json`](./tokens.json)  
> **Runtime token source:** [`src/index.css`](../../src/index.css) · **JS motion source:** [`src/utils/motion.ts`](../../src/utils/motion.ts)  
> **Canonical primitives:** [`src/components/ui/parts.tsx`](../../src/components/ui/parts.tsx)  
> **Automated guardrails:** [`tests/design-system-guardrails.test.ts`](../../tests/design-system-guardrails.test.ts) (`pnpm test`)

This specification is the single source of truth for Feynest's visual and interaction language across every contributor, PR, and AI coding agent (Claude, Codex, Antigravity, OpenCode). Every new feature and UI touch must build on v1.0 tokens and primitives so consistency compounds over time instead of drifting.

---

## 1. Core Principles & Non-Negotiables

1. **Warm Monochrome DNA (Obsidian & Cream Paper).**  
   Feynest plays in warm charcoal/obsidian darks and warm cream-stone lights. Never introduce decorative brand hues (orange, purple, indigo, or decorative teal/amber chrome — including replacing teal wires, cyan dock highlights, and amber Folder Settings chrome with monochrome). Color is reserved strictly for **genuine semantic state** (online/healthy green, needs-attention amber, error/destructive red, info cyan) and **exempt data/user palettes**: terminal ANSI colors, syntax highlighting, git branch graph lanes, usage charts/heatmaps, user-chosen sticky-note paper, and pets.
2. **The Golden Opacity Rule (with two explicit architectural exceptions).**  
   - **Floating navigation chrome ONLY** uses translucent glass (`.tc-float`, `--chrome-glass` + `--glass-filter`): Left Rail, Index Panel, floating chat composer, unpinned Grid hover tab rail, collapsed pane tab, small hover menus, and portaled `WirePanel`. **Glass never nests** (never place a `backdrop-filter` inside another `backdrop-filter`). Text on glass must be `--text-secondary` or stronger. Under `@media (prefers-reduced-transparency: reduce)`, `.tc-float` falls back to opaque `--surface-card` with `backdrop-filter: none`.
   - **Every reading & working pane is 100% opaque (`.tc-pane` / `--surface-pane`)** from top pixel to bottom pixel: Artifacts, Memory, Workdesk History, Usage, Tasks (Board & Detail), Files, Changes, Git History, Individual File panes, NotePage, Manager Chat, Grid Session Chat, Settings, and Folder Settings. Where pane and canvas share a tone (Dark), `--divider-strong` + `--shadow-elev-2` separate them cleanly.
   - **Two explicit exceptions (never break these):**
     1. **Grid Browser Projection Apertures:** `.tc-wd-main[data-window]` and `.tc-pane[data-browser]:not([data-phase])` (`.tc-wd-box`) remain transparent pass-through wrappers with `backdrop-filter: none` because the live projected `BrowserCard` renders beneath them and provides the opaque viewport backing.
     2. **Manager Chat Custom Background Picture:** User-chosen manager chat wallpaper (`WorkspaceManagerPill`) paints *over* the opaque `--surface-pane` base — never strip this feature.
3. **Tonal Steps Over 1px Lines.**  
   Do not wrap every toolbar, rail, card, and sub-section in `1px solid var(--border)`. Express hierarchy with **4 calm neutral surface tiers** (`--bg` → `--surface-pane` → `--surface-card` → `--surface-inset`), decorative `--divider` hairlines only where spatial separation requires one, and accessible `--control-border` (`>= 3:1`) where an input, button, or off-switch needs a clear interactive boundary.
4. **Zero Feature Stripping.**  
   Design-system and polish passes harmonize appearance, spacing, surface, and controls — they **never** silently remove, rename, or relocate existing tabs, filters, metrics, or workflows (Memory's `Memory / History` tabs stay below the place header; Usage keeps `Overview | Analytics | History`, time ranges, activity filters, and totals; Manager keeps custom wallpaper; File panes keep unsaved-change save/close & return flows). Any functional or navigation change requires explicit user confirmation first.
5. **Dark & Light Parity + Verified AA Contrast.**  
   No hardcoded `#hex` colors in feature CSS or UI components. Every semantic color token resolves cleanly in both `[data-theme="dark"]` and `[data-theme="light"]`, stays 1:1 synchronized between `tokens.json` and `src/index.css`, and passes **WCAG AA contrast** (`>= 4.5:1` for all text & status chips; `>= 3:1` for `--control-border` & `--focus-ring`) across all 5 surfaces.

---

## 2. Token Architecture (DTCG-Style 3-Tier)

Tokens live in [`tokens.json`](./tokens.json) and synchronize 1:1 into [`src/index.css`](../../src/index.css) (verified automatically by `tests/design-system-guardrails.test.ts`):

- **Tier 1 (Primitives):** Warm stone/paper ramps, 4px spacing scale, role radii, typography sizes/leading/weights, and motion timings/easings.
- **Tier 2 (Semantic Tokens):** The **only** color, surface, divider, state, shadow, and status tokens referenced by feature CSS and components. Legacy names (`--surface`, `--surface-hover`, `--sidebar`, `--border`, `--green`, `--amber`, `--red`, `--cyan`) remain alongside v1.0 tokens during Waves 1–4 and are migrated per wave (never bulk-aliased, because Light `--surface` `#f3f2ef` differs from `--surface-card` `#ffffff`).
- **Tier 3 (Component Layout & Layer Tokens):** Pane/tile header heights, control heights (`28px` sm / `32px` md), and scoped z-index tokens.

### Surface, State & Status Ladder (Tier 2)

| CSS Token | Dark | Light | Role |
|---|---|---|---|
| `--bg` | `#1a1918` | `#eae8e4` | Canvas floor & window backdrop |
| `--surface-pane` | `#1a1918` | `#f5f4f0` | **100% opaque** body & header for every reading/working pane |
| `--surface-card` | `#222120` | `#ffffff` | Lifted cards, task tiles, active nav rows, code wells |
| `--surface-card-hover` | `#2a2928` | `#ebe9e4` | Interactive card hover |
| `--surface-inset` | `#141312` | `#e2e0dc` | Recessed sidebars, task lanes, segmented wells, search inputs, preview rails |
| `--chrome-glass` | `rgba(34,33,32,0.84)` | `rgba(255,255,255,0.86)` | **Floating chrome ONLY** (paired with `--glass-filter`, `--chrome-edge`, `--chrome-highlight`, `--chrome-shadow`) |
| `--divider` | `rgba(255,255,255,0.07)` | `rgba(28,25,23,0.08)` | Whisper-quiet decorative hairline |
| `--divider-strong` | `rgba(255,255,255,0.13)` | `rgba(28,25,23,0.15)` | Elevated pane, popover & focused tile edge |
| `--fill-hover` / `--fill-pressed` / `--fill-selected` | `6% / 12% / 9%` warm white | `5% / 11% / 8%` warm ink | Row, button & menu interaction states |
| `--control-border` | `#7a7773` | `#7d7871` | Accessible `>= 3:1` boundary for inputs & off-switches |
| `--focus-ring` | `#a8a59f` | `#6b6660` | Unified `2px solid` `:focus-visible` outline (all buttons, links, inputs, tabs, switches) |
| `--text-primary` / `--text-metadata` / `--text-secondary` / `--text-muted` | `#e4e2df` / `#b5b2ab` / `#a09d97` / `#949189` | `#1c1917` / `#4a4540` / `#57534e` / `#66615b` | All four pass `>= 4.5:1` AA on every surface |
| `--text-faint` | `#3e3c39` | `#c4c0ba` | Decorative non-text glyphs only |
| `--status-ok` / `--status-ok-ink` / `--status-ok-soft` | `#4ade80` / `#4ade80` / `14%` | `#16a34a` / `#166534` / `11%` | **Rule:** `--status-*` is for graphical dots/marks; `--status-*-ink` is for readable text & chips (`>= 4.5:1`) |
| `--status-warn` / `--status-warn-ink` / `--status-warn-soft` | `#d4a24e` / `#d4a24e` / `15%` | `#d97706` / `#92400e` / `12%` | Needs-attention mark vs ink |
| `--status-err` / `--status-err-ink` / `--status-err-soft` | `#e87272` / `#ee8585` / `16%` | `#dc2626` / `#a51b1b` / `11%` | Error/destructive mark vs ink |
| `--status-info` / `--status-info-ink` / `--status-info-soft` | `#6cc4b0` / `#6cc4b0` / `14%` | `#0d9488` / `#115e59` / `12%` | Informational mark vs ink |
| `--ink-0` / `--ink-1` / `--ink-2` / `--ink-3` / `--ink-4` | `#3a3835` / `#625f5b` / `#918e89` / `#c2bfb9` / `#f4f2ee` | `#d8d5cf` / `#a8a39b` / `#7d7871` / `#4f4a45` / `#1c1917` | 5-step monochrome data-viz ink scale (Usage in Ink: empty → light/dotted track → before/mid → cache hatch/pacing mark → solid/now/peak) |

### Radius & Squircle Scale

Feynest uses Apple-native squircle curvature (`corner-shape: squircle` paired with `border-radius`, natively supported in Feynest's Electron Chromium engine; mobile uses equivalent native corner curves):

| Token | Value | Applies To |
|---|---|---|
| `--radius-ctrl` | `9px` | Inputs, buttons, rail rows, dropdown triggers, segmented tabs |
| `--radius-card` | `12px` | Cards, task cards, inset lanes, code/diff wells |
| `--radius-tile` | `14px` | **All Canvas tiles** (Terminal, Browser, File, Task, Artifact) |
| `--radius-pane` | `22px` | Modals (`SettingsModal`, `FolderSettingsModal`), floating `.tc-pane` shells, Index Panel |
| `--radius-pill` | `999px` | Status chips, filter pills, true circular icon orbs (do not apply squircle to circles) |

### Header Heights, Pane Width & Elevation

- **Pane Header (`--pane-header-h`):** `48px` single-row height across workspace/folder panes (`CanvasPage`, `WorkdeskTab`, `ChatList`, `TerminalConversation`). Placement hosts and views coordinate via shared header slots (identity/leading, back/breadcrumb, actions, placement controls, close) so no view stacks a `52px` outer bar above a redundant `48px` inner title bar.
- **Canvas Tile Header (`--tile-header-h`):** `36px` unified header across Terminal, Browser, File, Task, and Artifact tiles on the Canvas.
- **Wide-by-Default Policy:** Every workspace/folder/file pane opens `wide` by default unless explicitly listed as narrow; any user-resized width saved in `paneStore` always wins.
- **Elevation:** Every Canvas tile carries `--shadow-elev-1` in **both Dark and Light modes**, lifting to `--shadow-elev-2` when focused.

### Scoped Z-Index Architecture (Canvas-Local vs. App-Wide)

Canvas layers live inside the canvas viewport stacking context; app-wide layers live at the window/portal root. Never mix them or hardcode arbitrary `z-index >= 100` values in feature code.

**Canvas-local (inside one shared transformed viewport context):**
- `0` — Canvas floor (dot grid & wallpaper)
- `10` — Resting Canvas wires (always rendered **behind** tiles)
- `20..399` — Unified click-to-front tile stack across Terminal, Browser, File, Task, Artifact & Sticky (re-ranked deterministically on raise; **never reorder live `<webview>` DOM nodes**)
- `400` — Active/hovered wire, drag preview, handles, labels, and live message flights (always visible above tiles)

**App-wide (migrated together as `--z-*` tokens in Wave 0):**

| Token | Value | Contents |
|---|---|---|
| `--z-grid` | `100` | Grid workdesk area |
| `--z-pane` | `200` | Docked and floating panes |
| `--z-chrome` | `500` | Left Rail, Index Panel, floating composer, unpinned Grid hover rail |
| `--z-inspector` | `600` | Portaled `WirePanel` inspector |
| `--z-modal` | `700` | `SettingsModal`, `FolderSettingsModal`, and standard dialogs |
| `--z-confirm` | `800` | `ConfirmDialog` (layers cleanly above modals & `WirePanel`) |
| `--z-menu` | `900` | Portaled `Dropdown` menus & popovers (always above modals; dismiss stack closes menus on Escape/modal open) |
| `--z-toast` | `950` | Notices & toasts |
| `--z-tooltip` | `1000` | Tooltips |
| `--z-capture` | `1100` | Screenshot picker & drag ghosts |

---

## 3. Typography, Iconography & Motion

- **Fonts:**  
  - UI & prose: `--font-sans` (`"Geist Sans"`, system Apple SF fallback). **Never** write bare `"Geist"`.  
  - Code, paths, diffs, SHAs & stats: `--font-mono` (`"Geist Mono"`, monospace) defined in `@theme` and `:root`, with `font-variant-numeric: tabular-nums`.
- **Type Scale:** Use only the 10 frozen `--text-*` tokens (`10 / 11 / 12 / 13 / 14 / 16 / 20 / 22stat / 26stat / 32hero`) + `--leading-*` and `--weight-*`. Map legacy fractional sizes explicitly: `10.5px → 11px (--text-xs)`, `11.5px → 12px (--text-sm)`, `12.5px → 13px (--text-base)`.
- **Iconography:**  
  - **Pebbles (`src/icons/pebbles/PebbleIcon.tsx`):** Landmark navigation, rail icons, dock entries, folder tool strip, Finder file types.  
  - **Lucide (`lucide-react`, stroke `1.75`):** Small UI chrome & action icons.  
  - **Banned:** Raw Unicode arrows/symbols (`↗`, `⇆`, `▾`) as primary interactive button glyphs in new or refactored controls.
- **Motion:**  
  - CSS timings: `--duration-instant` (`80ms`), `--duration-quick` (`140ms`), `--duration-natural` (`240ms`), `--duration-deliberate` (`280ms` in both `@theme` and `:root`).  
  - CSS easings: `--ease-standard` (`cubic-bezier(0.2, 0, 0, 1)`) and `--ease-glide` (`cubic-bezier(0.22, 1, 0.36, 1)`, critically damped — **no bounce**, matching [`src/utils/motion.ts`](../../src/utils/motion.ts)).  
  - Respect `@media (prefers-reduced-motion: reduce)` everywhere.

---

## 4. Canonical Component Inventory

Import from [`src/components/ui/parts.tsx`](../../src/components/ui/parts.tsx) and [`src/components/ui/`](../../src/components/ui/) before writing custom controls. Primitives marked **new** settle their API once 2+ real screens adopt them:

| Primitive | Status | Role / Replaces |
|---|---|---|
| `Button` / `.tc-btn` | new (Wave 0) | Canonical buttons (`tone: primary \| neutral \| quiet \| danger`, `size: sm 28px \| md 32px`, `busy`); replaces `.tc-tk-btn` borrowing & bespoke buttons |
| `IconButton` | stable (`IconButton.tsx`) | Required accessible label + tooltip; unified radius & focus ring |
| `Field` / `TextInput` / `TextArea` / `SearchInput` | new (Wave 0) | Canonical inputs with unified `--control-border`, `:focus-visible`, label/hint/error |
| `Dropdown` | upgraded (Wave 0) | Portaled to `--z-menu`, shared dismiss stack, disabled options, placeholder, Home/End, typeahead, edge clamping; replaces native `<select>` |
| `Switch` | upgraded (Wave 0) | Boolean on/off toggles with `>= 24px` hit target & `--control-border` off-track; replaces custom `.art-tog` |
| `Checkbox` | new (Wave 0) | Multi-select checkboxes (distinct from boolean `Switch`) |
| `Segmented` | upgraded (Wave 0) | `as="tabs"` (views with arrow keys & roving focus) vs `as="radio"` (value choices like `WirePanel`); replaces duplicate segmented controls |
| `Modal` | new (Wave 0) | Shared portaled dialog shell (scrim, `22px` squircle, focus trap & restore via `ConfirmDialog` helpers, layered Escape, optional left rail) |
| `ConfirmDialog` | stable (`ConfirmDialog.tsx`) | Destructive/confirm dialogs at `--z-confirm` (`800`); replaces `window.confirm` |
| `PanelHeader` | upgraded (Wave 0) | Unified `48px` pane header with back, icon, title, meta, tabs & actions slots |
| `SectionHeader` | stable | Consistent uppercase section labels |
| `StatusChip` | upgraded (Wave 0) | Semantic status pills (`ok \| warn \| err \| info \| neutral`) using `--status-*-ink` on `--status-*-soft` |
| `ListRow` / `ChoiceRow` | upgraded (Wave 0) | Container + primary button + sibling actions slot (never nested `<button>`s) |
| `EmptyState` | upgraded (Wave 0) | Calm icon + title + copy + optional primary action |
| `Kbd` | stable | Keyboard shortcut chips |
| `PebbleIcon` | stable (`src/icons/pebbles/`) | Landmark, folder strip, dock & Finder file icons |

**Shared Dismiss Stack (`src/components/ui/dismissStack.ts`):** Every portaled popover, `Dropdown`, `WirePanel`, `Modal`, and `ConfirmDialog` registers on one ordered stack so Escape closes only the topmost layer and clicking inside a portaled child counts as inside its opener.

---

## 5. Locked Product-Level Ergonomics (v1.0 Decisions)

- **Grid Mode Unpinned Vertical Tab Rail:** Floating over the left ~180px of the active pane on hover when unpinned is **intentional** (pinning shifts the pane so it does not overlap). Animate via `clip-path` (not `width` layout thrashing) at `--duration-deliberate` (`280ms` open / `~200ms` close) `--ease-glide`, keep keyboard-focus expansion & Escape-to-close, and paint with `--chrome-glass`.
- **Index Panel Default Folder Expansion:** Auto-expand **only the active Manager's folder** by default; if the active Manager's folder cannot be resolved, do not auto-expand any folder. Keep inactive folders collapsed while still displaying their status/attention dots so waiting questions stay visible. Store manual user expand/collapse overrides per workdesk (`override ?? managerDefault`) so navigation or background updates never fight user clicks.
- **Index Panel Lists (Dec 31, 2026):** Every list inside a folder folds: Chats, Terminals, Worktrees, Archived. Chats and Terminals start open; Worktrees and Archived start folded. A folded list still says what's inside, with one mark each for *needs you*, *running* and *new*, and a count. Folds are kept per workdesk. Rows sit one step (`17px`) inside their folder with no guide line. Under the folder name is one row of places (Files, Changes, Artifacts, More); **More** holds Memory, History, Actions and Folder settings. A finished chat is **archived** (never "settled").
- **Left Rail (Dec 31, 2026):** `44px` wide, `34px` buttons, `20px` icons, `26px` agent tiles. **Hover shows the name only.** **Right-click (two-finger tap) shows the list** of what's open, read from the tiles and their properties. **Click** on an agent keeps the Local/Cloud and folder choices, with what's already open listed above them. A small bar beside an icon means it has something open here; an amber dot means something needs you. An agent that isn't pinned still shows while it has something open. Usage sits at the foot with Settings, because it's about the app and not this workdesk.
- **Settings Modals & Entry Points:** App Settings (`SettingsModal`) and Folder Settings (`FolderSettingsModal`) remain **two separate modals** sharing the exact same v1.0 `Modal` shell, `--scrim`, left-rail layout, and `22px` squircle frame (no internal switcher between them; monochrome icons/borders, never amber chrome). Folder Settings is also reachable from **More** in each folder's row of places in the Index Panel.
- **Memory Navigation Placement:** Memory's inner view tabs (`Memory / History`) remain **inside the place content area below the header**, never moved into the top pane header bar.
- **Canvas Connectors & `WirePanel`:** Resting Canvas wires use **rounded orthogonal** routing layered **behind** tiles (`z-index: 10` inside the shared viewport) with evenly distributed edge ports (deterministic opposite-end ordering, corner radius clamped to half shortest segment, no obstacle avoidance needed because wires pass behind tiles). Hovered/active wires, handles, labels, and live message flights render in the upper canvas layer (`z-index: 400`). Zoomed-out Map view keeps curved overview links. Clicking a wire opens a portaled frosted `--chrome-glass` squircle `WirePanel` (`--z-inspector: 600`) in Geist Sans with Foundation `Segmented` (`as="radio"`), Lucide icons, max-height scroll, and shared dismiss-stack handling.

---

## 6. Waves 0–5 Implementation Plan & Exit Gates

| Wave | Scope | Exit Evidence |
|---|---|---|
| **Wave 0: Executable Foundation & Freeze** | Sync all v1.0 tokens & `.tc-pane` into `src/index.css`; fix undefined vars (`--danger`, `--background`, `--button-*`); add `Button`, `Field`/`TextInput`/`SearchInput`, `Checkbox`, `Modal`, `dismissStack.ts`; upgrade `Dropdown`, `Segmented`, `ListRow`, `Switch`, `StatusChip`, `PanelHeader`, `EmptyState`; unify app-wide `--z-*` in one commit; portal `WirePanel` (`--z-inspector`) & wire it into `dismissStack` (visual restyle stays in Wave 5); upgrade `tests/design-system-guardrails.test.ts` (CSS↔JSON sync, WCAG AA contrast, TSX AST exact-count ratchets, z-index ratchet, undefined-var check); answer Canvas `<ViewportPortal>` stacking spike (fallback if blocked: resting wires behind tiles while browsers stay in their own layer); flip `tokens.json` to `1.0.0` `frozen`. | `pnpm typecheck` + `tests/design-system-guardrails.test.ts` 100% green; Dropdown works inside `WirePanel` & modals; Canvas stacking spike answered. |
| **Wave 1: Opaque Panes, Wide Defaults & Unified 48px Headers** | Move reading/working panes (`PaneFrame`, `GridArea`, `PanelBox`, `SessionsOverlay`, `WorkdeskTab` SessionChat) to `.tc-pane` while preserving transparent Grid browser projection apertures & Manager custom wallpaper; widen default `CanvasPage` (`changes`, `history`) & `FileEditorDrawer` (respecting user-saved `paneStore` widths); unify `48px` pane headers without losing back/save/close/Show-on-canvas; fix `board.css` `"Geist Sans"`, Settings rail dead `!important`, Light xterm bg, and `electron/main.ts` window launch bg. | Grid browsers & Manager wallpaper intact; zero glass seams or Light smudge blotches; zero clipped code drawers (`AGENTS.md` full width). |
| **Wave 2: Navigation Chrome & Settings Modals** | Index Panel: per-workdesk folder override state (active Manager's folder open by default, collapsed attention dots visible) + Settings gear icon in each folder's tool strip; Grid unpinned vertical tab rail smooth `clip-path` `--ease-glide` transition; unify `SettingsModal` & `FolderSettingsModal` onto shared `Modal` shell (separate modals, monochrome, replace raw `<select>` & checkboxes in Settings/Accounts/CustomAgents/HarnessProfiles/FolderSettings). | Full keyboard/Escape pass through both Settings modals & portaled `Dropdown`s; folder toggles never snap back; Grid rail glides smoothly. |
| **Wave 3: Working Panes (Tasks, Files, Changes, Git History, Artifacts, NotePage)** | Homogenize `Files` (squircles, tonal inset preview, `Dropdown`/`Switch`), `Tasks` (opaque `--surface-pane` + `--surface-inset` lanes, replace `.tc-tk-btn` with `Button`), `Changes` & `Git History` (wide tonal wells), `Artifacts` (`Dropdown`/`Switch`, clean `EmptyState`), `NotePage` (single 48px header, opaque sheet). Shrink ratchets in same commits. | All controls/workflows preserved; Dark + Light screenshots clean; zero raw `<select>`/`<input type="checkbox">` left in migrated files. |
| **Wave 4: Reading Panes (Memory, Workdesk History, Usage, Overview)** | Retire all `--mp-*` hardcoded hexes in `memory.css`; borderless tonal Handover & History cards (keeping `Memory / History` tabs below place header); harmonize `Usage` cards & toolbar (preserving ALL tabs/ranges/filters/totals, removing `.tc-tk-btn` borrowing, portaling inline modal); harmonize `Overview` (`WorkdeskView`, `Dropdown`, squircle cards). | Explicit feature-preservation checklist 100% intact for Memory, History, Usage, Overview; Dark + Light verified. |
| **Wave 5: Canvas Tiles, Unified Stacking, Orthogonal Wires, `WirePanel` & Final Guardrail Hardening** | Unify Canvas tiles to `14px` squircle + `36px` header + Dark/Light `--shadow-elev-1`; single shared viewport stacking context (`20..399`) preserving live `<webview>` stability & Grid projection; pure tested rounded-orthogonal wire router + split resting (`z=10`) / upper (`z=400`) layers; portaled frosted squircle `WirePanel` (`--z-inspector: 600`); clean remaining legacy CSS & tighten guardrail baselines. | Full `pnpm typecheck`, `pnpm typecheck:electron`, unpiped `pnpm test`; live Electron Dev App Dark + Light verification across all surfaces; dev app left running for hand-testing. |

---

## 7. Governance, Freeze Policy & Automated Enforcement

### Freeze Policy
- **v1.0 token names and values are frozen** once Wave 0 lands. Feature PRs must reuse Tier 2 semantic tokens and `src/components/ui/parts.tsx` primitives.
- **Adding or modifying a token** updates (1) `docs/design-system/tokens.json`, (2) `src/index.css` (both dark & light), (3) `docs/design-system/README.md`, and (4) `tests/design-system-guardrails.test.ts` in the same commit. Accessibility contrast fixes never require a major version bump.

### Automated CI Guardrails (`pnpm test`)
[`tests/design-system-guardrails.test.ts`](../../tests/design-system-guardrails.test.ts) runs on every `pnpm test` and enforces:
1. **1:1 `tokens.json` ↔ `src/index.css` Parity:** Every Dark and Light semantic token in `tokens.json` resolves and matches `src/index.css` exactly.
2. **WCAG AA Contrast Gate:** Every text and status-ink token passes `>= 4.5:1` on all 5 surfaces and soft status chips; `--control-border` and `--focus-ring` pass `>= 3:1`.
3. **Exact-Count TSX AST Ratchets:** Uses TypeScript's AST parser to enforce exact legacy counts of raw `<select>` and `<input type="checkbox">` (fails upward on new debt AND flags downward so baselines are tightened immediately).
4. **No New Hardcoded `#hex` Colors in Feature CSS** outside `src/index.css` (ratcheted per legacy file).
5. **No Bare `"Geist"` Font Typos** in CSS or TSX.
6. **No Cross-Module `.tc-tk-btn` Borrowing** outside `src/tasks/`.
7. **No Undefined `var(--...)` References** without fallback in `src/` stylesheets (catching broken references like `--danger` or `--background`).
8. **No `window.confirm` / `window.alert` / `window.prompt`** outside ratcheted legacy call sites.
9. **App-Wide Z-Index Ratchet (Wave 0) & Glass Allowlist (Wave 1):** Prevents arbitrary hardcoded `z-index` values outside `--z-*` tokens and enforces that `.tc-float` / `backdrop-filter` glass only appears on approved floating chrome selectors.
