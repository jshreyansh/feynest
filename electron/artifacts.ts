import fs from "fs";
import path from "path";
import { Readable } from "stream";
import {
  ARTIFACT_MANIFEST,
  ARTIFACT_SCHEME,
  KIT_PREFIX,
  VERSIONS_DIR,
  VIEWER_PREFIX,
  VIEWER_SHELL,
  artifactPageUrl,
  artifactThumbUrl,
  internetAllowed,
  isArtifactManifestPath,
  isSafeRelativePath,
  viewerFor,
  type ArtifactManifest,
  type ArtifactPlace,
  type ArtifactsChanged,
  type ArtifactSummary,
} from "../shared/artifacts";
import {
  artifactKey,
  artifactLiveState,
  artifactRoots,
  fallbackRootFor,
  readManifest,
  resolveArtifactFile,
  scanArtifacts,
  thumbnailPath,
  walkArtifact,
  type ArtifactRoot,
  type FoundArtifact,
} from "./artifact-store";
import { FileTreeWatcher } from "./file-tree-watcher";

/**
 * Artifacts in main (docs/architecture/artifacts.md, pieces 2, 4 and 5):
 * which artifacts each workdesk has, watching their folders, and what the
 * feynest-artifact scheme serves and lets a page reach. No Electron here,
 * so all of it is tested on its own; electron/artifact-sandbox.ts puts it
 * on the session.
 */

// ── Where a workdesk keeps them ───────────────────────────────────────────

export interface FolderPlace {
  path: string;
  /** The project's name. */
  label: string;
  /** A worktree's branch; none for the project's own folder. */
  branch?: string;
}

/** Each workdesk's folders and worktrees, from the saved state, by workdesk id. */
export function workdeskPlaces(state: unknown): Map<string, FolderPlace[]> {
  const out = new Map<string, FolderPlace[]>();
  const canvases = (state as { workspace?: { canvases?: unknown } } | null)?.workspace?.canvases;
  if (!Array.isArray(canvases)) return out;
  for (const canvas of canvases) {
    if (!canvas || typeof canvas !== "object" || typeof canvas.id !== "string") continue;
    const projects = (canvas as { scene?: { projects?: unknown } }).scene?.projects;
    const places: FolderPlace[] = [];
    const seen = new Set<string>();
    const add = (p: FolderPlace) => {
      const key = path.resolve(p.path);
      if (seen.has(key)) return;
      seen.add(key);
      places.push({ ...p, path: key });
    };
    if (Array.isArray(projects)) {
      for (const project of projects) {
        const pr = project as { name?: unknown; path?: unknown; worktrees?: unknown } | null;
        if (!pr || typeof pr.path !== "string" || !path.isAbsolute(pr.path)) continue;
        const label = typeof pr.name === "string" && pr.name ? pr.name : path.basename(pr.path);
        add({ path: pr.path, label });
        if (!Array.isArray(pr.worktrees)) continue;
        for (const wt of pr.worktrees) {
          const w = wt as { name?: unknown; path?: unknown; isPrimary?: unknown } | null;
          if (!w || typeof w.path !== "string" || !path.isAbsolute(w.path) || w.isPrimary) continue;
          add({ path: w.path, label, ...(typeof w.name === "string" && w.name ? { branch: w.name } : {}) });
        }
      }
    }
    out.set(canvas.id, places);
  }
  return out;
}

// ── What a page may reach ─────────────────────────────────────────────────

/** `feynest-artifact://<key>/<rel>` split, the path decoded; null for anything else. */
export function parseArtifactUrl(url: string): { key: string; rel: string; search: URLSearchParams } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${ARTIFACT_SCHEME}:`) return null;
  if (!/^[0-9a-f]{24}$/.test(u.hostname)) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname.replace(/^\/+/, ""));
  } catch {
    return null;
  }
  return { key: u.hostname, rel, search: u.searchParams };
}

/**
 * Whether a request from an artifact's page may go out. The page's own
 * artifact, and data: and blob: it made itself: yes. Another artifact, the
 * disk (file:) and every other scheme: never. The internet: only when the
 * artifact's switch is on.
 *
 * `ownerKey` is the artifact whose page asked; a page's own first load is
 * owned by the artifact it loads.
 */
export function artifactRequestAllowed(target: string, ownerKey: string | null, internet: boolean): boolean {
  let u: URL;
  try {
    u = new URL(target);
  } catch {
    return false;
  }
  switch (u.protocol) {
    case "data:":
    case "blob:":
      return true;
    case `${ARTIFACT_SCHEME}:`:
      return !!ownerKey && u.hostname === ownerKey;
    case "http:":
    case "https:":
    case "ws:":
    case "wss:":
      return !!ownerKey && internet;
    case "devtools:":
      return true;
    default:
      return false;
  }
}

/** The page's Content-Security-Policy when it is offline: its own origin and nothing else. A second wall behind the request filter. */
export function offlineCsp(key: string): string {
  const self = `'self' ${ARTIFACT_SCHEME}://${key} data: blob:`;
  return [
    `default-src ${self}`,
    `script-src ${self} 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'`,
    `style-src ${self} 'unsafe-inline'`,
    `connect-src ${self}`,
    `img-src ${self}`,
    `media-src ${self}`,
    `font-src ${self}`,
    `frame-src ${self}`,
    `worker-src ${self}`,
    "form-action 'none'",
    "base-uri 'self'",
  ].join("; ");
}

// ── Serving files ─────────────────────────────────────────────────────────

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  mmd: "text/plain; charset=utf-8",
  mermaid: "text/plain; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  pdf: "application/pdf",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  glb: "model/gltf-binary",
  gltf: "model/gltf+json",
  bin: "application/octet-stream",
  hdr: "application/octet-stream",
};

export function mimeFor(file: string): string {
  const ext = path.extname(file).slice(1).toLowerCase();
  return MIME[ext] ?? "application/octet-stream";
}

function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

/** A file, with `Range` honoured so a video seeks without reading all of it. */
export function serveFile(file: string, range: string | null, headers: Record<string, string> = {}): Response {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return plain(404, "Not found");
  }
  const base: Record<string, string> = {
    "content-type": mimeFor(file),
    "accept-ranges": "bytes",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  };
  const body = (start: number, end: number) =>
    Readable.toWeb(fs.createReadStream(file, { start, end })) as unknown as ReadableStream<Uint8Array>;
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start: number;
    let end: number;
    if (!m[1]) {
      const suffix = Number(m[2]);
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    }
    if (start >= size || start > end) {
      return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
    }
    return new Response(size ? body(start, end) : null, {
      status: 206,
      headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) },
    });
  }
  return new Response(size ? body(0, size - 1) : null, { status: 200, headers: { ...base, "content-length": String(size) } });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The page a built-in viewer runs in. Its settings ride in a JSON block, read by the viewer: no inline script. */
export function viewerShellHtml(manifest: ArtifactManifest, opts: { version?: number; theme?: string }): string {
  const viewer = viewerFor(manifest.entry);
  const root = opts.version ? `${VERSIONS_DIR}/${opts.version}/` : "";
  const theme = opts.theme === "light" ? "light" : "dark";
  const config = JSON.stringify({ viewer, entry: manifest.entry, root, title: manifest.title, kind: manifest.kind, theme }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="${theme}">
<title>${escapeHtml(manifest.title)}</title>
<link rel="stylesheet" href="/${KIT_PREFIX}tokens.css">
<link rel="stylesheet" href="/${VIEWER_PREFIX}viewers/viewer.css">
<script defer src="/${KIT_PREFIX}boot.js"></script>
</head>
<body>
<div id="feynest-viewer-root"></div>
<script type="application/json" id="feynest-viewer-config">${config}</script>
<script type="module" src="/${VIEWER_PREFIX}viewers/${viewer}.js"></script>
</body>
</html>
`;
}

export interface ArtifactLookup {
  /** The artifact's real folder and its manifest as last read, by key. */
  lookup(key: string): { dir: string; manifest: ArtifactManifest } | null;
  /** Where the bundled viewers are. */
  viewersDir: string;
  /** Where the bundled offline craft kit assets live (`/__feynest/kit/`). */
  kitDir?: string;
}

/**
 * What `feynest-artifact://<key>/<path>` answers. Only a file inside that
 * artifact's real folder, links followed (resolveArtifactFile), or one of
 * the bundled viewers; anything else is a 404 that says no more.
 *
 * `onlyThumbnail` is the app window's own session: there it serves the
 * thumbnail and nothing else.
 */
export async function handleArtifactRequest(
  request: { url: string; headers: { get(name: string): string | null } },
  deps: ArtifactLookup,
  opts: { onlyThumbnail?: boolean } = {},
): Promise<Response> {
  const parsed = parseArtifactUrl(request.url);
  if (!parsed) return plain(400, "Bad address");
  const found = deps.lookup(parsed.key);
  if (!found) return plain(404, "No such artifact");
  const { dir, manifest } = found;
  if (opts.onlyThumbnail) {
    if (parsed.rel !== `${VERSIONS_DIR}/thumb.png`) return plain(404, "Not found");
    const file = resolveArtifactFile(dir, parsed.rel);
    return file ? serveFile(file, null) : plain(404, "Not found");
  }
  const headers: Record<string, string> = {};
  if (!internetAllowed(manifest)) headers["content-security-policy"] = offlineCsp(parsed.key);

  if (parsed.rel === VIEWER_SHELL) {
    const v = Number(parsed.search.get("v"));
    const version = Number.isSafeInteger(v) && v > 0 ? v : undefined;
    return new Response(viewerShellHtml(manifest, { version, theme: parsed.search.get("theme") ?? undefined }), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...headers },
    });
  }
  if (parsed.rel === `${VIEWER_PREFIX}files.json`) {
    // What's in the artifact (or a kept version), for the gallery: a page can't list a folder.
    const v = Number(parsed.search.get("v"));
    const base = Number.isSafeInteger(v) && v > 0 ? path.join(dir, VERSIONS_DIR, String(v)) : dir;
    const files = fs.existsSync(base) ? await walkArtifact(base) : [];
    return new Response(JSON.stringify(files.map((f) => ({ path: f.rel, size: f.size }))), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
    });
  }
  if (parsed.rel.startsWith(`${VIEWER_PREFIX}kit/`)) {
    const kitRoot = deps.kitDir ?? path.resolve(deps.viewersDir, "..", "artifact-kit");
    const rel = parsed.rel.slice(`${VIEWER_PREFIX}kit/`.length);
    const file = resolveArtifactFile(kitRoot, rel);
    if (!file) return plain(404, "Not found");
    return serveFile(file, request.headers.get("range"), { ...headers, "cache-control": "max-age=3600" });
  }
  if (parsed.rel.startsWith(VIEWER_PREFIX)) {
    const rel = parsed.rel.slice(VIEWER_PREFIX.length);
    const file = resolveArtifactFile(deps.viewersDir, rel.replace(/^viewers\//, ""));
    if (!file) return plain(404, "Not found");
    // The viewers don't change while the app runs.
    return serveFile(file, request.headers.get("range"), { ...headers, "cache-control": "max-age=3600" });
  }
  // `/` is the entry.
  const rel = parsed.rel === "" ? manifest.entry : parsed.rel;
  if (!isSafeRelativePath(rel)) return plain(404, "Not found");
  const file = resolveArtifactFile(dir, rel);
  if (!file) return plain(404, "Not found");
  return serveFile(file, request.headers.get("range"), headers);
}

// ── The registry and the watcher ──────────────────────────────────────────

interface Entry {
  key: string;
  dir: string;
  manifestPath: string;
  manifest: ArtifactManifest;
  place: ArtifactPlace;
  modified: number;
  unsaved: boolean;
  stamp: string;
  thumbStamp: number;
}

export interface ArtifactServiceOptions {
  feynestDir: string;
  /** Every workdesk's id. */
  workdeskIds(): string[];
  /** A workdesk's folders and worktrees. */
  places(workdeskId: string): FolderPlace[];
  /** Something in a workdesk's artifacts changed: these keys were added, changed or removed. */
  onChanged(change: ArtifactsChanged): void;
  /** Off in tests that drive refresh() themselves. */
  watch?: boolean;
  debounceMs?: number;
}

/**
 * Which artifacts each workdesk has, kept current: each folder's
 * `artifacts/` is watched (and the folder itself, for `artifacts/` to
 * appear), and a change anywhere re-reads that workdesk's artifacts and
 * says which ones changed. Artifacts made outside Feynest — by any agent,
 * an editor, a git pull — show up the same way.
 */
export class ArtifactService {
  private entries = new Map<string, Entry>();
  /** The keys each workdesk had at its last scan. */
  private byWorkdesk = new Map<string, Set<string>>();
  private watcher: FileTreeWatcher | null;
  private watched = new Set<string>();
  private timers = new Map<string, NodeJS.Timeout>();
  private scanning = new Map<string, Promise<ArtifactSummary[]>>();
  private again = new Set<string>();
  /** Folders an agent works in that the saved workdesk doesn't list yet (it saves a moment later). */
  private noted = new Map<string, FolderPlace[]>();

  constructor(private readonly opts: ArtifactServiceOptions) {
    this.watcher = opts.watch === false ? null : new FileTreeWatcher(new Set([".git", "node_modules"]), (dir) => this.changedUnder(dir), () => {}, 400);
  }

  rootsFor(workdeskId: string): ArtifactRoot[] {
    const places = this.opts.places(workdeskId);
    const known = new Set(places.map((p) => path.resolve(p.path)));
    const noted = (this.noted.get(workdeskId) ?? []).filter((p) => !known.has(path.resolve(p.path)));
    if (noted.length) this.noted.set(workdeskId, noted);
    else this.noted.delete(workdeskId);
    return artifactRoots([...places, ...noted], fallbackRootFor(this.opts.feynestDir, workdeskId));
  }

  /**
   * A folder of this workdesk that its saved state may not list yet: a
   * terminal's own folder, added a moment ago. It counts as a place until the
   * saved workdesk lists it.
   */
  noteFolder(workdeskId: string, folder: string): void {
    const resolved = path.resolve(folder);
    if (this.opts.places(workdeskId).some((p) => path.resolve(p.path) === resolved)) return;
    const list = this.noted.get(workdeskId) ?? [];
    if (list.some((p) => path.resolve(p.path) === resolved)) return;
    this.noted.set(workdeskId, [...list, { path: resolved, label: path.basename(resolved) }]);
  }

  /** The "Not in a folder" root of a workdesk. */
  fallbackRoot(workdeskId: string): string {
    return fallbackRootFor(this.opts.feynestDir, workdeskId);
  }

  /** Synchronous, for the scheme and the request filter: the last read of an artifact. */
  lookup(key: string): { dir: string; manifest: ArtifactManifest } | null {
    const e = this.entries.get(key);
    return e ? { dir: e.dir, manifest: e.manifest } : null;
  }

  /** Workdesk-scoped lookup (Audit 1): returns the artifact only if it belongs to `workdeskId`. */
  lookupForWorkdesk(workdeskId: string, key: string): { dir: string; manifest: ArtifactManifest } | null {
    const keys = this.byWorkdesk.get(workdeskId);
    if (!keys || !keys.has(key)) return null;
    const e = this.entries.get(key);
    return e ? { dir: e.dir, manifest: e.manifest } : null;
  }

  summary(key: string): ArtifactSummary | null {
    const e = this.entries.get(key);
    return e ? toSummary(e) : null;
  }

  /** A workdesk's artifacts, read now. */
  list(workdeskId: string): Promise<ArtifactSummary[]> {
    const running = this.scanning.get(workdeskId);
    if (running) {
      this.again.add(workdeskId);
      return running;
    }
    const run = this.scan(workdeskId).finally(() => {
      this.scanning.delete(workdeskId);
      if (this.again.delete(workdeskId)) void this.list(workdeskId);
    });
    this.scanning.set(workdeskId, run);
    return run;
  }

  private async scan(workdeskId: string): Promise<ArtifactSummary[]> {
    const found = await scanArtifacts(this.rootsFor(workdeskId));
    const before = this.byWorkdesk.get(workdeskId) ?? new Set<string>();
    const now = new Set<string>();
    const changed: string[] = [];
    const out: ArtifactSummary[] = [];
    for (const f of found) {
      const entry = await this.read(f);
      now.add(entry.key);
      const old = this.entries.get(entry.key);
      if (!old || old.stamp !== entry.stamp || old.unsaved !== entry.unsaved || old.thumbStamp !== entry.thumbStamp || !before.has(entry.key)) {
        changed.push(entry.key);
      }
      this.entries.set(entry.key, entry);
      out.push(toSummary(entry));
    }
    for (const key of before) {
      if (!now.has(key)) {
        changed.push(key);
        if (![...this.byWorkdesk.entries()].some(([id, keys]) => id !== workdeskId && keys.has(key))) this.entries.delete(key);
      }
    }
    this.byWorkdesk.set(workdeskId, now);
    this.syncWatches();
    if (changed.length) this.opts.onChanged({ workdeskId, keys: changed });
    return out.sort((a, b) => b.modified - a.modified);
  }

  private async read(f: FoundArtifact): Promise<Entry> {
    const live = await artifactLiveState(f.dir);
    let thumbStamp = 0;
    try {
      thumbStamp = fs.statSync(thumbnailPath(f.dir)).mtimeMs;
    } catch {
      // None yet.
    }
    return {
      key: f.key,
      dir: f.dir,
      manifestPath: f.manifestPath,
      manifest: f.manifest,
      place: f.place,
      modified: Math.max(f.modified, live.newest),
      unsaved: live.unsaved,
      stamp: live.stamp,
      thumbStamp,
    };
  }

  /**
   * An artifact named by its manifest's path — as a canvas tile names it —
   * when it is one of a workdesk's: under one of its folders' `artifacts/`
   * or its "Not in a folder" one. Anything else is null.
   */
  async inspect(manifestPath: string, workdeskId?: string): Promise<ArtifactSummary | null> {
    if (typeof manifestPath !== "string" || !path.isAbsolute(manifestPath) || !isArtifactManifestPath(manifestPath)) return null;
    let realDir: string;
    try {
      realDir = fs.realpathSync(path.dirname(manifestPath));
    } catch {
      return null;
    }
    const ids = workdeskId ? [workdeskId] : this.opts.workdeskIds();
    for (const id of ids) {
      for (const root of this.rootsFor(id)) {
        let realRoot: string;
        try {
          realRoot = fs.realpathSync(root.root);
        } catch {
          continue;
        }
        if (path.dirname(realDir) !== realRoot) continue;
        const manifest = await readManifest(realDir);
        if (!manifest) return null;
        const entry = await this.read({
          key: artifactKey(realDir),
          dir: realDir,
          manifestPath: path.join(realDir, ARTIFACT_MANIFEST),
          manifest,
          place: root.place,
          modified: manifest.updatedAt ?? 0,
        });
        this.entries.set(entry.key, entry);
        let wdKeys = this.byWorkdesk.get(id);
        if (!wdKeys) {
          wdKeys = new Set<string>();
          this.byWorkdesk.set(id, wdKeys);
        }
        wdKeys.add(entry.key);
        return toSummary(entry);
      }
    }
    return null;
  }

  /** Re-reads one artifact after main itself changed it (a save, a restore, the switch). */
  async touched(key: string): Promise<ArtifactSummary | null> {
    const e = this.entries.get(key);
    if (!e) return null;
    const manifest = await readManifest(e.dir);
    if (!manifest) return null;
    const entry = await this.read({ key, dir: e.dir, manifestPath: e.manifestPath, manifest, place: e.place, modified: manifest.updatedAt ?? 0 });
    this.entries.set(key, entry);
    const owners = [...this.byWorkdesk.entries()].filter(([, keys]) => keys.has(key)).map(([id]) => id);
    for (const id of owners.length ? owners : [null]) this.opts.onChanged({ workdeskId: id, keys: [key] });
    return toSummary(entry);
  }

  /** Every workdesk's roots watched, and nothing else: call when the workdesks' folders change. */
  syncWatches(): void {
    if (!this.watcher) return;
    const want = new Map<string, boolean>();
    for (const id of this.opts.workdeskIds()) {
      for (const root of this.rootsFor(id)) {
        if (fs.existsSync(root.root)) want.set(root.root, true);
        // The folder itself, one level, so `artifacts/` appearing is seen.
        if (root.place.kind === "folder" && fs.existsSync(root.place.folder)) {
          if (!want.has(root.place.folder)) want.set(root.place.folder, false);
        }
      }
    }
    const key = (dir: string, recursive: boolean) => `${recursive ? "r" : "f"}:${dir}`;
    const wantKeys = new Set([...want].map(([dir, r]) => key(dir, r)));
    for (const k of [...this.watched]) {
      if (wantKeys.has(k)) continue;
      this.watcher.unwatch(k.slice(2), k.startsWith("r:"));
      this.watched.delete(k);
    }
    for (const [dir, recursive] of want) {
      const k = key(dir, recursive);
      if (this.watched.has(k)) continue;
      if (this.watcher.watch(dir, recursive).ok) this.watched.add(k);
    }
  }

  /** Something changed under a watched folder: re-read every workdesk that has it, a moment later. */
  private changedUnder(dir: string): void {
    for (const id of this.opts.workdeskIds()) {
      const hit = this.rootsFor(id).some((r) => r.root === dir || (r.place.kind === "folder" && r.place.folder === dir));
      if (!hit) continue;
      const t = this.timers.get(id);
      if (t) clearTimeout(t);
      this.timers.set(
        id,
        setTimeout(() => {
          this.timers.delete(id);
          void this.list(id).catch((err) => console.warn("[artifacts] rescan failed:", err));
        }, this.opts.debounceMs ?? 250),
      );
    }
  }

  close(): void {
    this.watcher?.unwatchAll();
    this.watched.clear();
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

function toSummary(e: Entry): ArtifactSummary {
  return {
    key: e.key,
    dir: e.dir,
    manifestPath: e.manifestPath,
    place: e.place,
    manifest: e.manifest,
    modified: e.modified,
    thumbnail: e.thumbStamp ? artifactThumbUrl(e.key, e.thumbStamp) : null,
    url: artifactPageUrl(e.key, e.manifest),
    unsaved: e.unsaved,
  };
}

