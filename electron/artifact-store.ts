import fs from "fs";
import path from "path";
import { createHash } from "crypto";
import {
  ARTIFACT_MANIFEST,
  ARTIFACT_SCHEMA,
  ARTIFACTS_DIR,
  VERSIONS_DIR,
  isSafeRelativePath,
  isWritableArtifactPath,
  kindForEntry,
  newArtifactId,
  parseManifest,
  slugify,
  type ArtifactAuthor,
  type ArtifactKind,
  type ArtifactManifest,
  type ArtifactPlace,
  type ArtifactVersion,
} from "../shared/artifacts";

/**
 * Artifacts on disk (docs/architecture/artifacts.md, sections 1 and 3): the
 * folder format, finding them, writing them, and their versions. Plain Node
 * and no Electron, so it's tested on its own; electron/artifacts.ts serves
 * and watches what this finds.
 *
 * Versions: `.versions/<n>/` mirrors the artifact as it was at version n. A
 * file unchanged since version n-1 is a hard link to n-1's copy, so it costs
 * no space; a changed one is copied (a clone on APFS). The live folder is
 * never linked into the history: an agent writing a file in place would
 * otherwise rewrite every version that shares it.
 */

const MAX_FILES = 10_000;
const LOG = "log.json";
const INDEX = "index.json";
export const THUMBNAIL = "thumb.png";

/** Main's handle on an artifact and the host of its origin: lower-case hex, stable per folder. */
export function artifactKey(realDir: string): string {
  return createHash("sha256").update(realDir).digest("hex").slice(0, 24);
}

function real(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/**
 * The real path of a file inside an artifact, or null: a relative path that
 * is safe by its spelling, that exists, is a file, and whose real path (every
 * symlink followed) is still inside the artifact's own real folder. This is
 * the whole of what the feynest-artifact scheme may serve.
 */
export function resolveArtifactFile(artifactDir: string, rel: string): string | null {
  if (!isSafeRelativePath(rel)) return null;
  const root = real(artifactDir);
  if (!root) return null;
  const joined = path.resolve(root, ...rel.split("/"));
  if (!inside(joined, root) || joined === root) return null;
  const target = real(joined);
  if (!target || !inside(target, root) || target === root) return null;
  try {
    if (!fs.statSync(target).isFile()) return null;
  } catch {
    return null;
  }
  return target;
}

export interface LiveFile {
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
}

/** Every regular file of the artifact, without the history. Links are left out: they're never followed or copied. */
export async function walkArtifact(dir: string, opts: { withManifest?: boolean } = {}): Promise<LiveFile[]> {
  const out: LiveFile[] = [];
  const visit = async (abs: string, rel: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= MAX_FILES) return;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (!rel && entry.name === VERSIONS_DIR) continue;
      if (entry.name === ".DS_Store") continue;
      if (!rel && entry.name === ARTIFACT_MANIFEST && !opts.withManifest) continue;
      const childAbs = path.join(abs, entry.name);
      if (entry.isDirectory()) await visit(childAbs, childRel);
      else if (entry.isFile()) {
        const st = await fs.promises.stat(childAbs);
        out.push({ rel: childRel, abs: childAbs, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  };
  await visit(dir, "");
  return out;
}

async function hashFile(abs: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(abs).on("data", (c) => hash.update(c)).on("end", resolve).on("error", reject);
  });
  return hash.digest("hex");
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmp, data);
  await fs.promises.rename(tmp, file);
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.promises.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

export async function readManifest(dir: string): Promise<ArtifactManifest | null> {
  const parsed = parseManifest(await readJson(path.join(dir, ARTIFACT_MANIFEST)));
  return parsed.ok ? parsed.manifest : null;
}

export async function writeManifest(dir: string, manifest: ArtifactManifest): Promise<void> {
  await writeAtomic(path.join(dir, ARTIFACT_MANIFEST), JSON.stringify(manifest, null, 2) + "\n");
}

// ── Finding them ──────────────────────────────────────────────────────────

/** A place artifacts are kept: `<folder>/artifacts/`, or the workdesk's own folder for the rest. */
export interface ArtifactRoot {
  /** The folder holding one subfolder per artifact. */
  root: string;
  place: ArtifactPlace;
}

export interface FoundArtifact {
  key: string;
  /** Real path of the artifact's folder. */
  dir: string;
  manifestPath: string;
  manifest: ArtifactManifest;
  place: ArtifactPlace;
  /** Newest version's time, or the manifest's last change. */
  modified: number;
}

/** The roots of a workdesk: each folder and worktree's `artifacts/`, then the "Not in a folder" one. */
export function artifactRoots(
  folders: ReadonlyArray<{ path: string; label: string; branch?: string }>,
  fallbackRoot: string,
): ArtifactRoot[] {
  const seen = new Set<string>();
  const out: ArtifactRoot[] = [];
  for (const f of folders) {
    const root = path.join(path.resolve(f.path), ARTIFACTS_DIR);
    if (seen.has(root)) continue;
    seen.add(root);
    out.push({ root, place: { kind: "folder", folder: path.resolve(f.path), label: f.label, ...(f.branch ? { branch: f.branch } : {}) } });
  }
  out.push({ root: fallbackRoot, place: { kind: "none" } });
  return out;
}

/** The "Not in a folder" root of a workdesk. */
export function fallbackRootFor(feynestDir: string, workdeskId: string): string {
  const safe = workdeskId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "workdesk";
  return path.join(feynestDir, ARTIFACTS_DIR, safe);
}

/** Every artifact directly under each root: `<root>/<slug>/artifact.json`, with a manifest that parses. */
export async function scanArtifacts(roots: readonly ArtifactRoot[]): Promise<FoundArtifact[]> {
  const out: FoundArtifact[] = [];
  const keys = new Set<string>();
  for (const { root, place } of roots) {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const dir = real(path.join(root, entry.name));
      const realRoot = real(root);
      // A link out of the artifacts folder isn't one of its artifacts.
      if (!dir || !realRoot || !inside(dir, realRoot)) continue;
      const manifestPath = path.join(dir, ARTIFACT_MANIFEST);
      const manifest = await readManifest(dir);
      if (!manifest) continue;
      const key = artifactKey(dir);
      if (keys.has(key)) continue;
      keys.add(key);
      let mtime = 0;
      try {
        mtime = fs.statSync(manifestPath).mtimeMs;
      } catch {
        // Gone between reads.
      }
      out.push({ key, dir, manifestPath, manifest, place, modified: Math.max(manifest.updatedAt ?? 0, mtime) });
    }
  }
  return out;
}

// ── Writing ───────────────────────────────────────────────────────────────

export type FileSpec =
  | { path: string; text: string }
  | { path: string; base64: string }
  /** A file already on disk; the caller checks it may be read. */
  | { path: string; copyFrom: string };

export interface CreateInput {
  title: string;
  kind?: ArtifactKind;
  entry?: string;
  intent?: string;
  files?: FileSpec[];
  by?: ArtifactAuthor;
  note?: string;
}

/** A new artifact folder under `root`, its files, its manifest and version 1. */
export async function createArtifact(root: string, input: CreateInput): Promise<{ dir: string; manifest: ArtifactManifest; version: ArtifactVersion }> {
  const title = input.title.trim().slice(0, 200);
  if (!title) throw new Error("A title is needed");
  const entry = input.entry ?? "index.html";
  if (!isWritableArtifactPath(entry)) throw new Error(`entry ${JSON.stringify(entry)} must be a relative path inside the artifact`);
  await fs.promises.mkdir(root, { recursive: true });
  const base = slugify(title);
  let dir = "";
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(root, i === 1 ? base : `${base}-${i}`);
    try {
      await fs.promises.mkdir(candidate);
      dir = candidate;
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  if (!dir) throw new Error("No free folder name for this artifact");
  dir = fs.realpathSync(dir);
  await Promise.all(["media", "data"].map((d) => fs.promises.mkdir(path.join(dir, d), { recursive: true })));
  const manifest: ArtifactManifest = {
    schema: ARTIFACT_SCHEMA,
    id: newArtifactId(),
    title,
    kind: input.kind ?? kindForEntry(entry),
    entry,
    ...(typeof input.intent === "string" && input.intent.trim() ? { intent: input.intent.trim().slice(0, 300) } : {}),
    ...(input.by ? { createdBy: input.by } : {}),
    version: 0,
    size: 0,
  };
  await writeManifest(dir, manifest);
  if (input.files?.length) await writeArtifactFiles(dir, input.files);
  const version = await saveVersion(dir, { by: input.by, note: input.note ?? "Created" });
  return { dir, manifest: (await readManifest(dir))!, version };
}

/** Writes files into an artifact and removes others. Paths are checked; nothing escapes the folder. */
export async function writeArtifactFiles(dir: string, files: readonly FileSpec[], remove: readonly string[] = []): Promise<number> {
  const root = fs.realpathSync(dir);
  const target = async (rel: string): Promise<string> => {
    if (!isWritableArtifactPath(rel)) throw new Error(`${JSON.stringify(rel)} isn't a path inside the artifact`);
    const abs = path.resolve(root, ...rel.split("/"));
    await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    // Every folder on the way must still be the artifact's own, links followed.
    const parent = real(path.dirname(abs));
    if (!parent || !inside(parent, root)) throw new Error(`${JSON.stringify(rel)} leads out of the artifact`);
    // Never write through a link that's already there.
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) await fs.promises.unlink(abs);
    } catch {
      // Not there yet.
    }
    return abs;
  };
  let written = 0;
  for (const file of files) {
    const abs = await target(file.path);
    if ("text" in file) await writeAtomic(abs, file.text);
    else if ("base64" in file) await writeAtomic(abs, Buffer.from(file.base64, "base64"));
    else {
      const tmp = `${abs}.${process.pid}.copy.tmp`;
      await fs.promises.copyFile(file.copyFrom, tmp, fs.constants.COPYFILE_FICLONE);
      await fs.promises.rename(tmp, abs);
    }
    written++;
  }
  for (const rel of remove) {
    const abs = await target(rel);
    await fs.promises.rm(abs, { force: true, recursive: true });
  }
  return written;
}

// ── Versions ──────────────────────────────────────────────────────────────

interface IndexEntry {
  size: number;
  mtimeMs: number;
  hash?: string;
}
interface VersionIndex {
  version: number;
  files: Record<string, IndexEntry>;
}

function versionsDir(dir: string): string {
  return path.join(dir, VERSIONS_DIR);
}

export async function listVersions(dir: string): Promise<ArtifactVersion[]> {
  const log = await readJson(path.join(versionsDir(dir), LOG));
  if (!Array.isArray(log)) return [];
  return log.filter((v): v is ArtifactVersion => !!v && typeof v === "object" && Number.isSafeInteger((v as ArtifactVersion).n));
}

async function readIndex(dir: string): Promise<VersionIndex | null> {
  const raw = (await readJson(path.join(versionsDir(dir), INDEX))) as VersionIndex | null;
  return raw && typeof raw === "object" && raw.files && typeof raw.version === "number" ? raw : null;
}

async function linkOrCopy(from: string, to: string): Promise<"link" | "copy"> {
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  try {
    await fs.promises.link(from, to);
    return "link";
  } catch {
    await fs.promises.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
    return "copy";
  }
}

/**
 * Snapshots the live folder as the next version: files unchanged since the
 * last version are hard-linked to it, the rest copied. Measures the size and
 * writes it, with the version, into the manifest.
 */
export async function saveVersion(dir: string, opts: { by?: ArtifactAuthor; note?: string } = {}): Promise<ArtifactVersion> {
  const manifest = await readManifest(dir);
  if (!manifest) throw new Error("Not an artifact: its artifact.json is missing or wrong");
  const vdir = versionsDir(dir);
  await fs.promises.mkdir(vdir, { recursive: true });
  const log = await listVersions(dir);
  const index = await readIndex(dir);
  const prevN = log.length ? log[log.length - 1].n : 0;
  const n = Math.max(prevN, manifest.version) + 1;
  const prevDir = prevN ? path.join(vdir, String(prevN)) : null;
  const staging = path.join(vdir, `${n}.${process.pid}.tmp`);
  await fs.promises.rm(staging, { recursive: true, force: true });
  await fs.promises.mkdir(staging, { recursive: true });

  const live = await walkArtifact(dir);
  const files: Record<string, IndexEntry> = {};
  let changed = 0;
  let size = 0;
  for (const f of live) {
    size += f.size;
    const before = index?.files[f.rel];
    const prevCopy = prevDir ? path.join(prevDir, ...f.rel.split("/")) : null;
    const prevExists = prevCopy ? fs.existsSync(prevCopy) : false;
    let same = false;
    let hash = before?.hash;
    if (before && prevExists && before.size === f.size) {
      if (before.mtimeMs === f.mtimeMs) same = true;
      else {
        hash = await hashFile(f.abs);
        same = hash === (before.hash ?? (await hashFile(prevCopy!)));
      }
    } else {
      hash = undefined;
    }
    const to = path.join(staging, ...f.rel.split("/"));
    if (same && prevCopy) {
      await linkOrCopy(prevCopy, to);
    } else {
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fs.promises.copyFile(f.abs, to, fs.constants.COPYFILE_FICLONE);
      changed++;
    }
    files[f.rel] = { size: f.size, mtimeMs: f.mtimeMs, ...(hash ? { hash } : {}) };
  }

  const now = Date.now();
  const next: ArtifactManifest = {
    ...manifest,
    version: n,
    size: size + Buffer.byteLength(JSON.stringify(manifest)),
    updatedAt: now,
    ...(opts.by ? { updatedBy: opts.by } : {}),
  };
  await writeManifest(dir, next);
  await fs.promises.writeFile(path.join(staging, ARTIFACT_MANIFEST), JSON.stringify(next, null, 2) + "\n");
  const final = path.join(vdir, String(n));
  await fs.promises.rm(final, { recursive: true, force: true });
  await fs.promises.rename(staging, final);

  const entry: ArtifactVersion = {
    n,
    at: now,
    ...(opts.by ? { by: opts.by } : {}),
    ...(opts.note ? { note: opts.note.slice(0, 200) } : {}),
    size: next.size,
    changed,
    files: live.length,
  };
  await writeAtomic(path.join(vdir, LOG), JSON.stringify([...log, entry], null, 2));
  await writeAtomic(path.join(vdir, INDEX), JSON.stringify({ version: n, files } satisfies VersionIndex));
  return entry;
}

/** The live folder differs from the newest version: something wrote to it since. */
export async function hasUnsavedChanges(dir: string): Promise<boolean> {
  return (await artifactLiveState(dir)).unsaved;
}

/**
 * One walk of the live folder: whether it differs from the newest version,
 * a stamp that changes whenever any of its files does (what a tile reloads
 * on), its size, and its newest file's time.
 */
export async function artifactLiveState(dir: string): Promise<{ unsaved: boolean; stamp: string; size: number; newest: number }> {
  const index = await readIndex(dir);
  const live = await walkArtifact(dir);
  const hash = createHash("sha1");
  let size = 0;
  let newest = 0;
  let unsaved = !index || live.length !== Object.keys(index.files).length;
  for (const f of live) {
    hash.update(`${f.rel}\0${f.size}\0${f.mtimeMs}\n`);
    size += f.size;
    newest = Math.max(newest, f.mtimeMs);
    const was = index?.files[f.rel];
    if (!was || was.size !== f.size || was.mtimeMs !== f.mtimeMs) unsaved = true;
  }
  try {
    const st = fs.statSync(path.join(dir, ARTIFACT_MANIFEST));
    hash.update(`manifest\0${st.mtimeMs}`);
  } catch {
    // Gone.
  }
  return { unsaved, stamp: hash.digest("hex").slice(0, 16), size, newest };
}

/**
 * Puts version n back as the live folder, then saves that as a new version,
 * so nothing is lost: the version it replaced is still in the history. The
 * manifest keeps what isn't the content (its id, the internet switch).
 */
export async function restoreVersion(dir: string, n: number, by?: ArtifactAuthor): Promise<ArtifactVersion> {
  if (!Number.isSafeInteger(n) || n < 1) throw new Error("No such version");
  const snapshot = path.join(versionsDir(dir), String(n));
  if (!fs.existsSync(snapshot)) throw new Error(`Version ${n} isn't kept`);
  const current = await readManifest(dir);
  if (!current) throw new Error("Not an artifact");
  const wanted = await walkArtifact(snapshot);
  const wantedSet = new Set(wanted.map((f) => f.rel));
  for (const f of await walkArtifact(dir)) {
    if (!wantedSet.has(f.rel)) await fs.promises.rm(f.abs, { force: true });
  }
  for (const f of wanted) {
    const to = path.join(dir, ...f.rel.split("/"));
    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    await fs.promises.rm(to, { force: true });
    // A copy, never a link: the live folder must not share bytes with the history.
    await fs.promises.copyFile(f.abs, to, fs.constants.COPYFILE_FICLONE);
  }
  await pruneEmptyDirs(dir);
  const old = parseManifest(await readJson(path.join(snapshot, ARTIFACT_MANIFEST)));
  if (old.ok) {
    await writeManifest(dir, { ...current, title: old.manifest.title, kind: old.manifest.kind, entry: old.manifest.entry });
  }
  return saveVersion(dir, { by, note: `Restored v${n}` });
}

async function pruneEmptyDirs(dir: string, top = true): Promise<boolean> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  let empty = true;
  for (const e of entries) {
    if (top && e.name === VERSIONS_DIR) {
      empty = false;
      continue;
    }
    if (e.isDirectory()) {
      const sub = path.join(dir, e.name);
      const keep = top && (e.name === "media" || e.name === "data");
      if ((await pruneEmptyDirs(sub, false)) && !keep) await fs.promises.rmdir(sub).catch(() => {});
      else empty = false;
    } else empty = false;
  }
  return empty;
}

export async function setAllowInternet(dir: string, on: boolean): Promise<ArtifactManifest> {
  const manifest = await readManifest(dir);
  if (!manifest) throw new Error("Not an artifact");
  const next: ArtifactManifest = { ...manifest };
  if (on) next.allowInternet = true;
  else delete next.allowInternet;
  await writeManifest(dir, next);
  return next;
}

export function thumbnailPath(dir: string): string {
  return path.join(versionsDir(dir), THUMBNAIL);
}

export async function writeThumbnail(dir: string, png: Buffer): Promise<void> {
  await fs.promises.mkdir(versionsDir(dir), { recursive: true });
  await writeAtomic(thumbnailPath(dir), png);
}
