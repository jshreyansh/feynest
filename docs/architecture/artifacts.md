# Artifacts

Status: **design approved 19 Dec 2026** (T-117); Phase 1 implemented on `feat/artifacts` (T-118).
Local verification: [`artifacts/phase-1-validation.md`](artifacts/phase-1-validation.md).
Mockup: [`artifacts/mockup.html`](artifacts/mockup.html).

## What and why

An artifact is something an agent makes for a person to look at, use or send:
a web page or mini app, a doc or report, a chart or diagram, a slide deck, an
image set, a video, a 3D scene, or a mix of these.

Today agents write such things as loose files. An `.html` opens as text, a
deck is a folder nobody can find, and sending it means zipping it up and
telling someone to "open index.html".

Decided with the user (19 Dec 2026):

- **Local first.** You can make, view and edit an artifact on the Mac with no
  account. It lives in the workdesk's folder as plain files.
- **Sharing depends on weight.** A light artifact exports as **one file**
  (`.html`, PDF, PNG, MP4). A heavy one (20–30 photos, video, documents, 3D)
  shares as a **link**, because one HTML file can't carry it: it would be
  hundreds of MB, load slowly, and be too big to send.
- **Links live on Feynest Cloud** (`feynest.si/a/<slug>`). You sign in to
  publish. **Anyone with the link can view it with no login.** A password and
  an expiry are optional.

### Where others stand (Dec 2026)

| Product | Made | Shared | Viewer needs login |
|---|---|---|---|
| Claude (new artifacts, Design, Slides, Code) | Anthropic cloud | Share dialog | **Yes**, a Claude account |
| Claude (legacy chat artifacts) | Anthropic cloud | Publish link | No |
| ChatGPT Canvas | OpenAI cloud | View-only link (Canvas reportedly retired May 2026) | In practice yes |
| Codex app | Local | **No sharing**, local preview only | n/a |
| v0, Lovable, Bolt | Their cloud | Deployed URL | No (full-stack apps) |

The gap is **local creation with link viewing that needs no login**. Feynest
fills it, and every link also points back to Feynest ("Made with Feynest").

## 1. The artifact on disk

An artifact is a folder, and it **belongs to a project folder, not to the
workdesk** (decided 19 Dec). A workdesk can hold several folders (and
worktrees), and each one keeps its own `artifacts/` at its root. Whoever opens
that folder later, on any workdesk, finds its artifacts there, and git can
track them if the user wants.

- An agent's artifact goes into the folder the agent works in (its cwd or
  worktree). `create_artifact` can name another folder of the same workdesk.
- A workdesk with no folder, or an agent working outside its folders, saves to
  `~/.feynest/artifacts/<workdesk>/` and the list shows it under "Not in a
  folder".

```
<project folder>/artifacts/
  q4-launch-report/
    artifact.json        ← manifest (below)
    index.html           ← entry: what the tile shows
    media/               ← photos, video, audio, 3D models, PDFs
    data/                ← CSV/JSON a chart or app reads
    .versions/           ← snapshots, newest last (not shipped on export or publish)
```

`artifact.json`:

```json
{
  "schema": "feynest/artifact/v1",
  "id": "art_8f3k2m",
  "title": "Q4 launch report",
  "kind": "report",               // page | app | report | chart | diagram | slides | gallery | video | 3d | mixed
  "entry": "index.html",          // or "slides.md", "chart.json", "scene.glb", "cut.mp4"
  "createdBy": { "agent": "claude", "terminal": "…" },
  "version": 7,
  "size": 184213004,              // bytes, measured on save
  "published": { "slug": "q4-launch-report-x7", "version": 6, "visibility": "public", "expires": null }
}
```

- **Kinds that aren't HTML** get a built-in viewer, so agents don't hand-roll
  one each time:
  - `slides.md`: Markdown slides, split on `---`, presented full screen
  - `chart.json`: a Vega-Lite spec
  - `diagram.mmd`: Mermaid
  - `.glb` / `.gltf`: a 3D viewer
  - images: a gallery
  - video: a player
  - Markdown: a doc
- **Versions:** each save by an agent (or by "Save version") copies changed
  files into `.versions/<n>/`. Media is hard-linked when unchanged, so it
  costs no extra space. A tile can step back through versions and restore one.

## 2. Showing it: the artifact tile

There's a new canvas and grid tile kind, `artifact`, beside the existing file
tiles (`src/canvas/FileTileNode.tsx`).

- **Preview:** the entry renders in a **sandboxed** `<webview>` on its own
  partition, served from a new scheme
  `feynest-artifact://<id>/<path>`. Like `tc-attachment`, it's registered as
  privileged in `electron/main.ts`.
  - The main process only serves files inside that artifact's folder, so no
    `..` escapes and no other paths.
  - Media streams with range requests, so video seeks and big files load on
    demand.
  - There's no Node, no preload API and no `window.tacit`. The page can't
    reach the disk, the app or other tiles.
  - Network access is **off by default**. A per-artifact "Allow internet"
    switch covers pages that load CDNs or call APIs. It's shown on the tile
    and is always off for artifacts that came from someone else.
- **Tile chrome:**
  - title, kind badge, size, version
  - **Open** (full view in a tab)
  - **Export** and **Publish** (or **Published · 1.2k views** once live)
  - a version scrubber
- **Live reload:** when an agent writes to the folder, the tile reloads (the
  file watcher already exists in `electron/file-tree-watcher.ts`).
- **Platform boundary:** the renderer reaches all of this only through
  `window.tacit.artifacts.*`, with narrow IPC handlers in a new
  `electron/artifacts.ts`, each validating that the artifact id maps to a
  folder in this workdesk.

### The Artifacts page (find them without Finder)

There's a new **Artifacts** item on the far-left rail beside Tasks and Memory,
built like Memory's places page (`src/components/MemoryView.tsx`,
`memory/PlacesNav.tsx`):

- **Left: places.**
  - **All** (every artifact in this workdesk)
  - then **each folder and worktree** of the workdesk with its count
  - then "Not in a folder"
- **Right: a grid of artifact cards.** Each card shows:
  - a thumbnail (a snapshot taken on save)
  - title, kind badge, size, and "edited 2 h ago by Claude"
  - published state (**Published · 1.2k views**)
- **Filters and search:** kinds (Pages & apps, Docs, Charts & diagrams,
  Slides, Media, 3D), sort (Recent, Name, Size) and search across titles.
- **Card actions:**
  - **Open** (tab)
  - **Show on canvas** (focus its tile, or place one)
  - **Share**
  - **Reveal in Finder**
  - **Delete** (moves the folder to the Trash)
- The list is fed by a watcher on each folder's `artifacts/*/artifact.json`,
  so artifacts made outside Feynest (another agent, a git pull) show up too.

## 3. How agents make and change artifacts

These are new MCP tools in `feynest-bridge`, backed by the API server, the
same route as `spawn_note` and `draw`:

| Tool | Does |
|---|---|
| `create_artifact` | Makes the folder and manifest from a title, kind and entry. Optionally places a tile next to the calling agent. |
| `update_artifact` | Writes files into it (or the agent edits them directly in the folder), bumps the version, reloads the tile. |
| `get_artifact` | Manifest, file list, size, published state. |
| `screenshot_artifact` | A PNG of the tile, so the agent can check its own work. |

Agents can also just write the folder with their own file tools. Feynest
notices a new `artifacts/*/artifact.json` and offers it as a tile.

**Publishing and unpublishing are never agent tools.** They send content off
the Mac, so only the person can click Publish.

## 4. Sharing tiers

The **Share** menu picks the right way from the artifact's size and content:

| Tier | When | What you get |
|---|---|---|
| **One file** | under ~20 MB, no video | A self-contained `.html`: CSS, JS, fonts and images inlined (base64 adds ~33%). Opens by double-click, works offline. |
| **Static export** | docs, slides, charts, single media | PDF (docs, slides), PNG/SVG (charts, diagrams), MP4 (video) |
| **Feynest bundle** | heavy, must stay offline | `Name.feynest`, a zip with the manifest. Double-click opens it in Feynest as an artifact tile. Without Feynest, it's a plain zip with the same `index.html`. |
| **Link** | heavy, or "I just want a link" | Feynest Cloud publish (section 5) |

When the one-file tier would be too big, the menu says so plainly ("This has
4 videos (380 MB): one file won't open well. Share a link or a bundle
instead.") and doesn't offer a broken file.

## 5. Feynest Cloud links

### Publish flow (the person, never an agent)

1. **Publish** on the tile → sign in once with GitHub. Supabase GitHub auth
   already exists in `electron/auth.ts` but isn't switched on.
2. A review sheet lists **exactly what will leave this Mac**: file count,
   total size, largest files, and whether the page makes network calls.
   Optional settings:
   - **Visibility:** Public link · Password
   - **Expiry:** never · 7 days · 30 days
   - **"Show 'Made with Feynest'":** on by default
3. Upload. Only changed files go up (content-hashed), and video gets a
   streaming copy. The link is `feynest.si/a/<slug>`.
4. The tile shows **Published · v6**. Later edits stay local until
   **Update link** is clicked, so nothing changes for viewers by surprise.
   **Unpublish** deletes it from the cloud right away.

### The viewer page

- **No login.** It's a plain page on `feynest.si/a/<slug>`. The artifact runs
  in a sandboxed iframe on a **separate domain** (e.g. `feynest-usercontent.com`),
  so an artifact's scripts can never touch feynest.si cookies. That's the
  same reason GitHub uses `githubusercontent.com`.
- Media loads lazily from storage via the CDN, video streams, and 3D models
  load on demand.
- A thin top bar shows the title, the author (GitHub name, optional), "Made
  with Feynest" and **Open in Feynest**, which downloads it as a bundle into
  the app (the growth loop).
- Password links ask for the password before loading anything.

### Backend (smallest that works)

| Piece | Choice | Why |
|---|---|---|
| Accounts | Supabase GitHub auth (already in the app) | No new sign-in system |
| Metadata | Supabase Postgres: artifacts, versions, views | One small table set |
| Files | **Cloudflare R2** + CDN | No download (egress) fees, which keeps video affordable |
| Upload | Signed upload URLs from a small API (Vercel functions beside feynest.si) | Files go straight from the Mac to R2 |
| Viewer | Next.js route on feynest.si + user-content domain | Same stack as the landing site |

### Limits, abuse and cost

- **Free limits** (to tune): 1 GB per published artifact, 5 GB per account,
  and video capped at 1080p by default.
- **Abuse:**
  - a "Report" link on every viewer page
  - unpublish-on-report review
  - basic scanning (malware hash, known phishing kits)
  - rate limits on publishing
  - the user-content domain contains any damage
- **Cost sketch (R2):**
  - storage about $0.015/GB-month, so 1,000 users × 2 GB ≈ $30/month
  - downloads are free on R2; operations and the CDN are small at this scale
- **Privacy:** published means anyone with the link can see it. Expiry and
  unpublish are always one click, and the privacy policy on feynest.si needs
  a section for published artifacts.

## 6. Build phases

| Phase | Ships | Needs |
|---|---|---|
| **1. Local artifacts** | Folder format, `feynest-artifact://` sandbox, artifact tile (preview, open, versions), built-in viewers (slides, chart, Mermaid, gallery, video, 3D, Markdown), MCP tools, live reload | App only |
| **2. Export** | One-file `.html` (with size check), PDF/PNG/MP4, `.feynest` bundle (export and open) | App only |
| **3. Feynest Cloud** | Sign-in, publish review sheet, upload, viewer page on feynest.si + user-content domain, password/expiry, unpublish, view counts, Open in Feynest | Supabase project, R2 bucket, a domain: **the user's OK and accounts before anything is created** |
| **4. Polish** | Comments on published artifacts, custom slugs, team sharing | Later |

Phases 1–2 alone already beat the Codex app (local, shareable as a file).
Phase 3 is what beats Claude and ChatGPT (links that need no login).

## Phase 1 build plan (local artifacts)

Scope: everything in sections 1–3 that runs on the Mac. **Not in Phase 1:**
export, the Share menu, Publish and Feynest Cloud. The tile shows no Share
button yet.

| # | Piece | Where | Notes |
|---|---|---|---|
| 1 | Manifest schema, kinds, validation | `shared/artifacts.ts` | `feynest/artifact/v1`; reject unknown schema, absolute or `..` entry paths |
| 2 | Discovery and watching | `electron/artifacts.ts` | Scan each workdesk folder and worktree for `artifacts/*/artifact.json` plus `~/.feynest/artifacts/<workdesk>/`; reuse `file-tree-watcher`; debounce; push `artifacts:changed` |
| 3 | Create, update and versions | `electron/artifacts.ts` | `.versions/<n>/` snapshots, hard-linking unchanged files; restore; size measured on save |
| 4 | `feynest-artifact://<id>/<path>` scheme | `electron/main.ts` + `electron/artifacts.ts` | Privileged like `tc-attachment`; serves only files inside that artifact's real path (resolve symlinks, refuse escapes); range requests for media |
| 5 | Sandbox | artifact webview partition | No preload, no Node, `contextIsolation`, `sandbox`; network blocked by `webRequest` on the partition except `feynest-artifact:`; "Allow internet" per artifact stored in the manifest |
| 6 | Narrow IPC and preload | `electron/preload.ts`, `src/types/index.ts` | `window.tacit.artifacts.{list, get, versions, restore, setAllowInternet, reveal, trash, thumbnail, onChanged}`; each validates the artifact id belongs to this workdesk; only the app's own window may call |
| 7 | Artifact tile | `src/canvas/` beside `FileTileNode` | Canvas and grid; header (title, kind, size, version, Open); sandboxed preview; version dots; live reload on change |
| 8 | Full view tab | `src/components/` | Version list with restore; "Allow internet" switch |
| 9 | Artifacts page | `src/artifacts/ArtifactsView.tsx`, opened as the `artifacts` folder tool (`src/actions/folderTools.ts`, rendered by `src/components/FolderToolView.tsx` beside MemoryView); rail item after Memory in `src/toolbar/LeftRail.tsx`; navigator row in `src/toolbar/ChatList.tsx` | Same layout as Memory: places (All, each folder and worktree, Not in a folder) on the left, cards on the right (thumbnail, kind, size, edited by, filters, search); card actions Open, Show on canvas, Reveal in Finder, Delete (to Trash). Wired exactly like Memory, with no page or pane mechanism of its own: the rail item opens it on All through `openFolderTool(workdeskArtifactsTool(id))`; in the navigator each folder block (Files / Changes / History / Memory / Actions) has an **Artifacts** row right after Memory, with the folder's count on the right as Actions shows, opening it already set to that folder (`openFolderTool({ kind: "artifacts", path })`). It opens where Memory opens: the pane on the canvas, a tab in the grid. Worktrees have no block of their own in the navigator yet, so theirs is reached from the page's places (T-119 turns these rows into an icon strip) |
| 10 | Built-in viewers | served from the app as internal viewer pages | `slides.md`, `chart.json` (Vega-Lite), `diagram.mmd` (Mermaid), gallery, video, `.glb` 3D, Markdown. **Bundled and lazy-loaded** (offline, no CDN); keep the app size win from 0.55.0 by loading each viewer only on use |
| 11 | Agent tools | `feynest-bridge` MCP + `electron/api-server.ts` | `create_artifact`, `update_artifact`, `get_artifact`, `screenshot_artifact`; default folder = caller's cwd or worktree; no publish tools |
| 12 | Thumbnails | `electron/artifacts.ts` | Capture on save (offscreen render) into `.versions/thumb.png` for the page |

**Checks:**
- unit tests for the manifest, path confinement (`..`, symlink, absolute), versions and hard links, discovery
- protocol tests for range requests and refused paths
- a test that a page in the sandbox can't fetch the internet or a file
- `pnpm typecheck`, `pnpm typecheck:electron` and `pnpm test:bounded`, unpiped
- a live run in an **isolated** instance (not the user's installed or dev app): an agent makes the Q4-style artifact (photos, video, chart, 3D) through the MCP tools; it appears as a tile and on the Artifacts page; versions restore; the internet stays blocked

**Rules:** platform boundary (only `window.tacit`); narrow IPC; no Electron
or Node in React; commit locally on a branch; nothing pushed or released.

## Open questions for the user

Decided 19 Dec: direction approved. Artifacts belong to a project folder
(`<folder>/artifacts/`), and an Artifacts page lists them by folder. "Made with
Feynest" is on by default and removable. Feynest Cloud gets a separate
user-content domain.

Still open:
1. **Free limits** for publishing (above), and whether paid tiers come later.
2. Whether `artifacts/` should be added to `.gitignore` by default (it isn't,
   for now).
