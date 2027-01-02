<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/logo-light.png">
  <img src="docs/logo-light.png" width="84" alt="Feynest">
</picture>

# Feynest

**The workdesk for AI builders.**  
Run Claude Code, Codex, Antigravity, OpenCode, browsers, files, artifacts, and shared memory on one canvas.

[Website](https://feynest.si) · [Download for macOS](https://feynest.si/download) · [Watch the 3-min Demo](https://youtu.be/DX_5UmiT4dA) · [Releases](https://github.com/jshreyansh/feynest/releases/latest) · [User Guide](./docs/user-guide.md) · [Design System](./docs/design-system/README.md)

[![GitHub release](https://img.shields.io/github/v/release/jshreyansh/feynest?style=flat-square)](https://github.com/jshreyansh/feynest/releases/latest)
[![Platform](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-111111?style=flat-square)](https://feynest.si/download)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

</div>

Feynest is derived from [TermCanvas](https://github.com/blueberrycongee/termcanvas) by blueberrycongee and contributors, licensed under MIT. TermCanvas supplied the Electron/React canvas and terminal workspace, worktree/session tooling, browser tiles, memory/session-indexing foundations, and Hydra orchestration. Its copyright and license notices are retained in [LICENSE](LICENSE); the original READMEs are preserved in [docs/upstream](docs/upstream/README.md).

## What Feynest adds

Building on that foundation, Feynest extends the workdesk with:

- A shared cross-agent memory layer extending the upstream memory/session tooling.
- Worker delegation and task tracking extending the inherited worktree/orchestration foundations.
- Browser agent controls, profile and saved-login workflows extending the inherited browser tiles.
- Interactive local artifacts, design boards and export tooling beyond the upstream headless artifact collection.
- A mobile companion and host workflows for steering the workdesk remotely.

Feynest is built with AI coding agents. The commit history keeps TermCanvas's original work and everything added since.

https://github.com/user-attachments/assets/376d7171-e1ec-4221-b708-c78ac3ea7e59

<p align="center">
  <sub>Introducing Feynest (3 min) — also in full 1080p on <a href="https://youtu.be/DX_5UmiT4dA">YouTube</a>.</sub>
</p>

---

## Why Feynest

When you run several coding agents across repos, worktrees, browsers, and docs, tabs and terminal splits fall apart fast. Feynest puts your entire workdesk in one place:

- **Infinite Canvas, Multi-Pane Grid & Native macOS Workdesk Menu** — Arrange terminals, chats, browsers, notes, files, and artifacts spatially on an infinite canvas with rounded-orthogonal agent wires, click-to-front tile stacking, stillness-by-default idle pausing (zero idle GPU churn and a lazily created Notch window), and a quiet warm-monochrome surface system, switch into **Grid mode** with draggable multi-pane splits and a smooth auto-hiding rail, or jump across workdesks and views straight from the native macOS **Workdesk** menu bar.
- **Featherweight Footprint, Living Paper & Fast Offline Start** — **Living Paper** (shared `3 live + 1 frozen` browser + artifact lease pool with `feynest-paper://` snapshots and offscreen agent browsing) is on by default, cutting heavy multi-tile memory by ~270 MB alongside non-blocking local startup (~0.5 s even offline), a 47% smaller startup renderer bundle, bounded chat/attachment/terminal/main-process memory, a ~303 MB arm64 Mac bundle with the full offline memory engine included, and an immortal C worker daemon (`mmap`-backed burst buffers) with fail-closed closed-window approval protection and windowless iPhone bridge continuity.
- **First-Class Coding Agents, Subagents & Structured Chat Steps** — Native support for **Claude Code**, **Codex**, **Antigravity**, and **OpenCode** (plus ACP Registry & custom ACP/CLI agents with custom icons) in both Chat and Terminal views, with unified model + effort tuning, one-click **Plan first** toggle, expandable chat step accordions with bounded large-payload inspection, multi-provider **Subagents** cards and an opaque Subagent Inspector, a unified message action row (Copy, Reply-to quote, 6-emoji Reaction tray, and native / `Claude ↔ Codex` / universal carry-over **Fork**), 2-line thread tiles, durable saved messages, session replay, and automatic failure recovery / model fallback.
- **Workdesk Manager, Unified Activity Tray, Verified Proofs & Hybrid Schedules** - Delegate bounded work with crash-atomic tracking, automatic parallel git worktree isolation, commit-bound proof verification, secret-scanning shields, folder checkups and interactive architecture maps, change walkthroughs, role-scoped MCP tool packs, non-destructive `verify_worktree_merge` checks, host-owned watches (`watch_node`), repeat-prompt schedule offers, and a redesigned collapsible floating **Manager Tray** above the composer unifying workers, subagents, shells, monitors, running Folder Actions, detected `localhost:<port>` dev servers (with 1-click Browser preview), active Scheduled Tasks, pending asks, and queued messages. Background workdesks keep spawning and steering workers even while you switch workdesks or minimize Feynest. Link managers across separate workdesks with `@Workdesk` handoffs, wake/hold policies, and verified cross-workdesk `Then` follow-ups.
- **Local, Cloud & Always-on Host Agents** - Start Claude Code, Codex, or Antigravity in their own provider's cloud with the login you already have (from your Mac or iPhone), **Move to Cloud** from a snapshot that never touches your working tree, and **Bring to Mac** (or pull automatically on wake) into a separate worktree for review. Run **`feyn host`** (Always-on Host) on a Mac mini or your own server to run coding agents itself and optionally pair 24/7 with your iPhone. Agents started by another agent keep running in the background when you quit Feynest.
- **Shared Cross-Agent Memory & Curator Nightly Tidy** - Decisions, preferences, repo facts, and workdesk handovers persist across sessions and are shared across every agent, whichever CLI it runs, with a dedicated **Memory Curator** tidy bar inside Memory for scheduled cleanup, reversible undo, and second-vendor task verification.
- **Built-In Browsers with Your Profiles & Saved Logins** - Import and sync Chrome profiles locally (encrypted cookies on disk, hardened macOS runtime fuses, and **"Signed in here"** protection so automatic Chrome syncs never overwrite a sign-in made in Feynest), store Keychain-encrypted **Saved logins** (with Touch ID / per-login confirmation, anchored in-page autofill, opt-in Chrome import, and secret-free agent sign-in approved right from Manager chat), set granular per-site agent permission levels (*Look only*, *Ask for big steps*, *Ask for every step*, *Full access*), and rely on automatic masking and blocking of password and payment card fields plus live action logs.
- **Local Artifacts, Design Boards & Type-Aware Exports** - Agents and builders create versioned local web apps, docs, charts, Mermaid diagrams, slides, galleries, video, and Figma-style multi-artboard **Design Boards** (with pan/zoom, live Tweaks, and pinned comments routed to the creator thread) rendered inside a hardened `feynest-artifact://` sandbox with bundled `Geist Sans` + Feynest UI tokens, automated `check_artifact` quality audits, and one-click exports to `DOCX`, `PPTX`, `PNG`, `SVG`, `HTML`, and `ZIP`.
- **Finder-Style Files Panel, Direct Changes, Responsive Index Panel & Unified Folder Settings** - Browse any folder in **List**, **Miller Columns**, or **Grid** views with persistent per-folder navigation, git badges, lazy thumbnails, and single-click live preview (playable video/audio, images/SVGs, scrollable code/Markdown/PDF), plus responsive folder tool strips (omitting git tools on non-git folders), honest workdesk-wide paginated **Settled** thread history (including removed `.worktrees/`, Claude, Codex, Kimi, and OpenCode sessions) with **Restore**, collapsed **Notes** with quick `+`, 1-click composer screenshots, direct full-width **Changes**, Actions, History, Memory, and a consolidated **Folder Settings** panel.
- **Guided First-Run Onboarding & Starter Workspace** - Auto-detects installed coding agents (with guided install and custom ACP CLI support if none are installed), lets you open any local folder or launch with the built-in `Feynest Starter` workspace, and walks you through canvas tools and tile wiring via an interactive 9-stop Spotlight Tour.
- **Feynest on Your Phone, Connected Hosts & Chief of Staff** - Pair the Feynest iPhone companion directly from **Settings -> Phone** by scanning a QR code (off by default; no account or sign-in), with custom Mac names, a native phone sidebar & Settings screen with blurred workdesk switcher, unified flat 2-line thread cards, paginated **Settled** history with read-only past viewers + 1-tap **Continue chat**, scroll-to-top batch chat history loading over the E2EE relay, and multi-Mac switching. Use your iPhone as a Face ID keyring to introduce and connect your Macs and Always-on Hosts to each other with per-client capability grants (`view`, `answer`, `drive`, `manage`) and instant revocation, so you can browse and steer remote workdesks right from your Desktop navigator. Switch workdesks, auto-wake dormant managers, manage linked workdesks and recurring schedules, chat across managers and synced coding workers (with live worker telemetry, 1-tap PTY-to-Chat switching, swipe-to-quote, custom wallpapers, and inline `Show agent` worker cards), spawn new agents on registered folders, talk hands-free with your **Chief of Staff** across paired Macs, and receive rich contextual push notifications, incoming VoIP rings with caller labels, and `Needs you` approvals end-to-end encrypted between your Macs and iPhone, with agent updates shown as quiet notes in chat and permission or stuck requests that lead straight to the right next step. Messages you send while offline are kept on the phone and delivered once.
- **Usage in Ink & Multi-Device Quota Tracking** — Track combined spend, tokens, and live 5-hour / 7-day usage windows across Claude, Codex, and Antigravity accounts on both Desktop and iPhone across all paired Macs and hosts over the E2EE relay, with a monochrome growing-dot year heatmap, dotted remaining-quota bars with elapsed-time markers, stacked Timeline sheets, a Fluted Glass & Light **Share Your Week** card (2400×1350 PNG), per-device filtering, and offline `"As of ..."` snapshots.
- **Quiet Surface Design System (v1.0)** — Frozen semantic token system ([`docs/design-system/`](./docs/design-system/README.md)), a quiet monochrome Pebbles icon set, Dark & Light AA-contrast surfaces, canonical UI primitives, and automated CI guardrails for contributors.

---

## Quick Start

### Download (macOS)

Grab the latest signed and notarized build from [**feynest.si/download**](https://feynest.si/download) or [GitHub Releases](https://github.com/jshreyansh/feynest/releases/latest).

> [!IMPORTANT]
> **Apple Silicon Macs (M1–M4):** pick the `arm64` DMG. Intel builds run under Rosetta 2 and will feel slower when panning and zooming the canvas.

### Build from Source

Requires Node.js 22+ and `pnpm` (`pnpm-lock.yaml` is the canonical lockfile):

```bash
git clone https://github.com/jshreyansh/feynest.git
cd feynest
pnpm install
pnpm dev
```

### Register the CLI

After launching Feynest, open **Settings → General → Command line interface** and click **Register** to put `feyn`, `axiom`, and `browse` on your `PATH`.

- **`feyn`** — Manage projects, worktrees, terminals, browsers, diffs, telemetry, and canvas state from any shell.
- **`axiom`** — Lead-driven multi-agent workflow orchestration across git worktrees (`init`, `dispatch`, `watch`, `merge`, `spawn`). See the [Axiom Orchestration Guide](./docs/axiom-orchestration.md).
- **`browse`** — Drive workdesk browser tiles directly from the CLI.

---

## Key Shortcuts

Every shortcut can be customized in **Settings → Shortcuts**.

| Shortcut | Action |
|---|---|
| <kbd>⌘</kbd><kbd>P</kbd> | Command Palette |
| <kbd>⌘</kbd><kbd>K</kbd> | Global Search (files, chats, sessions, commits, memory) |
| <kbd>⌘</kbd><kbd>E</kbd> | Zoom into focused tile / zoom out to fit |
| <kbd>⌘</kbd><kbd>]</kbd> / <kbd>⌘</kbd><kbd>[</kbd> | Cycle terminals, worktrees, or starred tiles |
| <kbd>⌘</kbd><kbd>F</kbd> | Star / unstar focused tile |
| <kbd>⌘</kbd><kbd>T</kbd> / <kbd>⌘</kbd><kbd>D</kbd> | New / close terminal in focused worktree |
| <kbd>⌘</kbd><kbd>O</kbd> | Add folder / project |
| <kbd>⌘</kbd><kbd>⇧</kbd><kbd>U</kbd> | Usage dashboard |
| <kbd>⌘</kbd><kbd>,</kbd> | Settings |

See the full [**User Guide**](./docs/user-guide.md) for canvas navigation, waypoints, wired connections, and agent workflows.

---

## Tech Stack

- **Desktop & Runtime:** Electron · Node.js · `node-pty` · `xterm.js` (WebGL)
- **Frontend:** React · TypeScript · Zustand · Tailwind CSS · CodeMirror 6 · React Flow
- **Build:** Vite · esbuild · `electron-builder`

---

## Privacy

Packaged builds send an anonymous first-launch install ping and at most one daily active-day ping (random local install UUID, app version, OS, OS major version, and CPU architecture — never code, paths, prompts, or personal info). Turn it off anytime in **Settings → General → Privacy** or by setting `DO_NOT_TRACK=1` / `FEYNEST_NO_TELEMETRY=1`.

## Links

- Website: [feynest.si](https://feynest.si)
- YouTube: [@feynest_si](https://www.youtube.com/@feynest_si)
- Instagram: [@feynest.si](https://www.instagram.com/feynest.si/)
- Releases & Changelog: [CHANGELOG.md](./CHANGELOG.md)

## License

MIT — see [LICENSE](LICENSE).
