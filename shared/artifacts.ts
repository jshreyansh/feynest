/**
 * Artifacts (docs/architecture/artifacts.md): something an agent makes for a
 * person to look at, use or send, kept as a plain folder that belongs to a
 * project folder: `<folder>/artifacts/<slug>/` with an `artifact.json`
 * manifest, an entry file, `media/`, `data/` and `.versions/`.
 *
 * Shared by main, which owns the folders and serves them sandboxed, and the
 * renderer, which shows them. Pure: no Node, no Electron.
 */

export const ARTIFACT_SCHEMA = "feynest/artifact/v1";
export const ARTIFACT_MANIFEST = "artifact.json";
export const ARTIFACTS_DIR = "artifacts";
export const VERSIONS_DIR = ".versions";
/** The scheme a sandboxed artifact page is served from: `feynest-artifact://<key>/<path>`. */
export const ARTIFACT_SCHEME = "feynest-artifact";
/** Under an artifact's own origin, the app's built-in viewers: never a file of the artifact. */
export const VIEWER_PREFIX = "__feynest/";
/** Under an artifact's own origin, the offline Craft Kit v1 assets (boot.js, tokens, fonts, libs). */
export const KIT_PREFIX = `${VIEWER_PREFIX}kit/v1/`;

export const ARTIFACT_KINDS = ["board", "page", "app", "report", "doc", "chart", "diagram", "slides", "gallery", "video", "3d", "mixed"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

const ARTIFACT_KIND_ALIASES: Record<string, ArtifactKind> = {
  "design-board": "board",
  design_board: "board",
  "design board": "board",
  designboard: "board",
  artboard: "board",
  artboards: "board",
  boards: "board",
  document: "doc",
  documents: "doc",
  docs: "doc",
  markdown: "doc",
  md: "doc",
  deck: "slides",
  slide: "slides",
  presentation: "slides",
  html: "page",
  webpage: "page",
  pages: "page",
  charts: "chart",
  graph: "chart",
  flowchart: "diagram",
  mermaid: "diagram",
  images: "gallery",
  photos: "gallery",
  "3d-model": "3d",
  "3d_model": "3d",
  model: "3d",
  glb: "3d",
  gltf: "3d",
};

/** Accepts exact kinds and common aliases (e.g. "design-board" -> "board") so agent tool calls don't trip on phrasing. */
export function normalizeArtifactKind(value: unknown): ArtifactKind | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim().toLowerCase();
  if ((ARTIFACT_KINDS as readonly string[]).includes(cleaned)) return cleaned as ArtifactKind;
  return ARTIFACT_KIND_ALIASES[cleaned];
}

/** The Artifacts page's kind filters. */
export const KIND_GROUPS = {
  boards: ["board"],
  pages: ["page", "app"],
  docs: ["report", "doc", "mixed"],
  charts: ["chart", "diagram"],
  slides: ["slides"],
  media: ["gallery", "video"],
  "3d": ["3d"],
} as const satisfies Record<string, readonly ArtifactKind[]>;
export type KindGroup = keyof typeof KIND_GROUPS;

export interface ArtifactAuthor {
  /** The agent's CLI (claude, codex, …) or "person". */
  agent: string;
  /** Its name on the workdesk, as people see it. */
  name?: string;
  terminal?: string;
}

export interface ArtifactManifest {
  schema: typeof ARTIFACT_SCHEMA;
  id: string;
  title: string;
  kind: ArtifactKind;
  /** Relative to the artifact's folder: what the tile shows. */
  entry: string;
  /** Optional one-line purpose statement (audience, goal, tone). */
  intent?: string;
  /** Newest version that passed `check_artifact` with 0 P0 issues. */
  checkedVersion?: number;
  createdBy?: ArtifactAuthor;
  /** Who saved the newest version. */
  updatedBy?: ArtifactAuthor;
  /** ms since the epoch, of the newest version. */
  updatedAt?: number;
  /** The newest version's number; 0 before the first save. */
  version: number;
  /** Bytes, measured on save, without .versions/. */
  size: number;
  /** The per-artifact "Allow internet" switch. Off unless the person turns it on. */
  allowInternet?: boolean;
  /** "imported": it came from someone else, so the internet stays off whatever the switch says. */
  origin?: "local" | "imported";
  /** Phase 3 (Feynest Cloud). Kept as found; Phase 1 never writes it. */
  published?: unknown;
}

export type ManifestResult = { ok: true; manifest: ArtifactManifest } | { ok: false; error: string };

/**
 * A path inside an artifact, as given in a manifest, a tool call or a URL:
 * relative, forward slashes, no `..`, no empty or dot parts, nothing hidden
 * at the top but what the format names. Checked again against the disk where
 * it's served (symlinks), this only rules out what is wrong by its spelling.
 */
export function isSafeRelativePath(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > 1024) return false;
  if (p.includes("\0") || p.includes("\\")) return false;
  if (p.startsWith("/") || /^[a-zA-Z]:/.test(p)) return false;
  const parts = p.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") return false;
  }
  return true;
}

/** A path a tool may write: safe, and not the history or the manifest (which main writes). */
export function isWritableArtifactPath(p: unknown): p is string {
  if (!isSafeRelativePath(p)) return false;
  const top = p.split("/")[0];
  return top !== VERSIONS_DIR && p !== ARTIFACT_MANIFEST && top !== VIEWER_PREFIX.slice(0, -1);
}

function isKind(k: unknown): k is ArtifactKind {
  return typeof k === "string" && (ARTIFACT_KINDS as readonly string[]).includes(k);
}

function author(raw: unknown): ArtifactAuthor | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.agent !== "string" || !r.agent) return undefined;
  return {
    agent: r.agent.slice(0, 64),
    ...(typeof r.name === "string" && r.name ? { name: r.name.slice(0, 120) } : {}),
    ...(typeof r.terminal === "string" && r.terminal ? { terminal: r.terminal.slice(0, 128) } : {}),
  };
}

/** A manifest as read from disk: the known schema, a safe entry, sane fields. */
export function parseManifest(raw: unknown): ManifestResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "not an object" };
  const r = raw as Record<string, unknown>;
  if (r.schema !== ARTIFACT_SCHEMA) return { ok: false, error: `unknown schema ${JSON.stringify(r.schema)}` };
  if (typeof r.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) return { ok: false, error: "bad id" };
  if (typeof r.title !== "string" || !r.title.trim()) return { ok: false, error: "no title" };
  if (!isSafeRelativePath(r.entry)) return { ok: false, error: "entry must be a relative path inside the artifact" };
  if (r.entry.split("/")[0] === VERSIONS_DIR || r.entry === ARTIFACT_MANIFEST) return { ok: false, error: "entry can't be the history or the manifest" };
  const kind = isKind(r.kind) ? r.kind : kindForEntry(r.entry);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  const createdBy = author(r.createdBy);
  const updatedBy = author(r.updatedBy);
  return {
    ok: true,
    manifest: {
      schema: ARTIFACT_SCHEMA,
      id: r.id,
      title: r.title.trim().slice(0, 200),
      kind,
      entry: r.entry,
      ...(typeof r.intent === "string" && r.intent.trim() ? { intent: r.intent.trim().slice(0, 300) } : {}),
      ...(typeof r.checkedVersion === "number" && Number.isFinite(r.checkedVersion) && r.checkedVersion >= 1
        ? { checkedVersion: Math.floor(r.checkedVersion) }
        : {}),
      ...(createdBy ? { createdBy } : {}),
      ...(updatedBy ? { updatedBy } : {}),
      ...(typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) ? { updatedAt: r.updatedAt } : {}),
      version: num(r.version),
      size: num(r.size),
      ...(r.allowInternet === true ? { allowInternet: true } : {}),
      ...(r.origin === "imported" ? { origin: "imported" as const } : {}),
      ...(r.published !== undefined ? { published: r.published } : {}),
    },
  };
}

/** Whether the page may reach the internet: the switch, and never for one from someone else. */
export function internetAllowed(m: Pick<ArtifactManifest, "allowInternet" | "origin">): boolean {
  return m.allowInternet === true && m.origin !== "imported";
}

export function fileExt(p: string): string {
  const name = p.split("/").pop() ?? p;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "bmp"]);
const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm", "ogv"]);
export const isImagePath = (p: string) => IMAGE_EXT.has(fileExt(p));
export const isVideoPath = (p: string) => VIDEO_EXT.has(fileExt(p));

/**
 * Which built-in viewer shows an entry, or "html" when the entry is a page
 * of its own. A folder (no extension) is a gallery of the pictures and
 * videos in it.
 */
export type ArtifactViewer = "board" | "html" | "slides" | "chart" | "mermaid" | "model" | "gallery" | "video" | "markdown";

export function viewerFor(entry: string): ArtifactViewer {
  const ext = fileExt(entry);
  const name = (entry.split("/").pop() ?? "").toLowerCase();
  if (name === "board.json" || name.endsWith(".board.json")) return "board";
  if (ext === "html" || ext === "htm") return "html";
  if (name.endsWith(".slides.md") || name === "slides.md") return "slides";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (name.endsWith(".vl.json") || name === "chart.json") return "chart";
  if (ext === "mmd" || ext === "mermaid") return "mermaid";
  if (ext === "glb" || ext === "gltf") return "model";
  if (VIDEO_EXT.has(ext)) return "video";
  return "gallery";
}

/** A kind for an entry when the manifest gives none. */
export function kindForEntry(entry: string): ArtifactKind {
  switch (viewerFor(entry)) {
    case "board": return "board";
    case "html": return "page";
    case "slides": return "slides";
    case "markdown": return "doc";
    case "chart": return "chart";
    case "mermaid": return "diagram";
    case "model": return "3d";
    case "video": return "video";
    default: return "gallery";
  }
}

/** A folder name from a title: `Q4 launch report` → `q4-launch-report`. */
export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || "artifact";
}

/** A new artifact id: `art_` and ten base-36 characters. */
export function newArtifactId(random: () => number = Math.random): string {
  let s = "";
  for (let i = 0; i < 10; i++) s += Math.floor(random() * 36).toString(36);
  return `art_${s}`;
}

/**
 * Whether a path is an artifact's manifest: `…/artifacts/<slug>/artifact.json`
 * in a folder, or `~/.feynest…/artifacts/<workdesk>/<slug>/artifact.json` for
 * one in no folder. Only the spelling: main decides whether it is one of a
 * workdesk's.
 */
export function isArtifactManifestPath(p: string): boolean {
  const parts = p.split(/[\\/]/);
  const n = parts.length;
  if (n < 3 || parts[n - 1] !== ARTIFACT_MANIFEST) return false;
  if (parts[n - 3] === ARTIFACTS_DIR) return true;
  return n >= 5 && parts[n - 4] === ARTIFACTS_DIR && /^\.feynest/.test(parts[n - 5]);
}

// ── What main hands the renderer ──────────────────────────────────────────

/** Where an artifact lives, as the Artifacts page groups it. */
export type ArtifactPlace =
  | { kind: "folder"; /** The folder or worktree's path. */ folder: string; label: string; branch?: string }
  | { kind: "none" };

export interface ArtifactSummary {
  /** Main's handle on it, and the host of its sandboxed origin. */
  key: string;
  /** Its folder, for showing and revealing. */
  dir: string;
  /** Its manifest's path: what a canvas tile names. */
  manifestPath: string;
  place: ArtifactPlace;
  manifest: ArtifactManifest;
  /** ms since the epoch: the newest version, or the manifest's last change. */
  modified: number;
  /** The newest thumbnail, as a URL the app may show; null before the first. */
  thumbnail: string | null;
  /** `feynest-artifact://<key>/` — the page's own URL. */
  url: string;
  /** The live folder differs from the newest version (an agent wrote to it directly). */
  unsaved: boolean;
}

export interface ArtifactVersion {
  n: number;
  at: number;
  by?: ArtifactAuthor;
  note?: string;
  size: number;
  /** Files whose bytes this version stores anew (the rest are hard links). */
  changed: number;
  files: number;
}

export type ArtifactsChanged = { workdeskId: string | null; keys: string[] };

/** "2 min ago", "3 h ago", "yesterday", "Dec 17". */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  if (h < 48) return "yesterday";
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ── URLs ──────────────────────────────────────────────────────────────────

/** The one session every artifact page runs in: no preload, no Node, its own storage per artifact origin. */
export const ARTIFACT_PARTITION = "persist:feynest-artifacts";

/** The shell page main writes for an entry a built-in viewer shows. */
export const VIEWER_SHELL = `${VIEWER_PREFIX}view.html`;

export interface ArtifactUrlOptions {
  /** A kept version to show instead of the live folder. */
  version?: number;
  /** The app's theme, for the built-in viewers (a page of its own picks its own). */
  theme?: "dark" | "light";
  /** Optional interactive state hash (`#state=<id>`) for `boot.js` / `check_artifact`. */
  state?: string;
}

/** The address a tile or the full view loads for an artifact. */
export function artifactPageUrl(key: string, manifest: Pick<ArtifactManifest, "entry">, opts: ArtifactUrlOptions = {}): string {
  const base = `${ARTIFACT_SCHEME}://${key}/`;
  const query = new URLSearchParams();
  if (opts.theme) query.set("theme", opts.theme);
  const hash = opts.state ? `#state=${encodeURIComponent(opts.state)}` : "";
  const root = opts.version ? `${VERSIONS_DIR}/${opts.version}/` : "";
  if (viewerFor(manifest.entry) === "html") {
    const q = query.toString();
    return `${base}${root}${manifest.entry.split("/").map(encodeURIComponent).join("/")}${q ? `?${q}` : ""}${hash}`;
  }
  if (opts.version) query.set("v", String(opts.version));
  const q = query.toString();
  return `${base}${VIEWER_SHELL}${q ? `?${q}` : ""}${hash}`;
}

/** The thumbnail's address, for the app's own window (main serves only this there). */
export function artifactThumbUrl(key: string, stamp: number): string {
  return `${ARTIFACT_SCHEME}://${key}/${VERSIONS_DIR}/thumb.png?t=${Math.round(stamp)}`;
}
