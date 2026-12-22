import fs from "fs";
import os from "os";
import path from "path";
import {
  ARTIFACT_KINDS,
  isWritableArtifactPath,
  viewerFor,
  type ArtifactAuthor,
  type ArtifactKind,
  type ArtifactSummary,
  type ArtifactVersion,
} from "../shared/artifacts";
import {
  createArtifact,
  listVersions,
  readManifest,
  saveVersion,
  walkArtifact,
  writeArtifactFiles,
  writeManifest,
  type FileSpec,
} from "./artifact-store";
import type { ArtifactCheckOptions, ArtifactCheckReport } from "../shared/artifact-check";
import { buildCraftBrief, type CraftBrief } from "./artifact-craft-brief";
import type { ArtifactService } from "./artifacts";

/**
 * What the agents' artifact tools do (docs/architecture/artifacts.md,
 * section 3 and piece 11): create_artifact, update_artifact, get_artifact,
 * screenshot_artifact. There is no publish tool, and there won't be: sending
 * an artifact off the Mac is the person's click alone.
 *
 * An agent's artifact goes into the folder it works in, when that is one of
 * its workdesk's; it may name another folder of the same workdesk; else it
 * goes to the workdesk's "Not in a folder". Files come as text, base64, or
 * a copy of a file already in one of the workdesk's folders or the temp
 * folder (for big media an agent made or fetched).
 */

export interface ToolCaller {
  id: string;
  name?: string;
  type?: string;
  workdesk: string;
  /** Where it works: its worktree or folder. */
  worktree?: string | null;
}

export interface ArtifactToolsDeps {
  service: ArtifactService;
  /** Every folder of every workdesk, for the files a copy may come from. */
  workdeskFolders: () => string[];
  capture: (key: string, opts: { width?: number; height?: number; theme?: "dark" | "light"; version?: number }) => Promise<Buffer>;
  check?: (key: string, opts: ArtifactCheckOptions) => Promise<{ report: ArtifactCheckReport; contactSheetPng: Buffer }>;
  thumbnail: (key: string) => Promise<boolean>;
}

type Refusal = Error & { status: number };
const refuse = (message: string, status = 400): Refusal => Object.assign(new Error(message), { status });

const MAX_FILES_PER_CALL = 500;
const MAX_INLINE_BYTES = 64 * 1024 * 1024;

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function author(caller: ToolCaller): ArtifactAuthor {
  return { agent: caller.type || "agent", ...(caller.name ? { name: caller.name } : {}), terminal: caller.id };
}

export class ArtifactTools {
  constructor(private readonly deps: ArtifactToolsDeps) {}

  /** Where a new artifact of this caller goes: `<folder>/artifacts`, or Not in a folder. */
  rootFor(caller: ToolCaller, folder?: unknown): { root: string; where: string } {
    const folders = this.deps.service.rootsFor(caller.workdesk).flatMap((r) => (r.place.kind === "folder" ? [{ root: r.root, folder: r.place.folder }] : []));
    // The deepest folder that holds it: a worktree inside a project is its own place.
    const pick = (dir: string) => {
      const resolved = path.resolve(dir);
      return folders.filter((f) => inside(resolved, f.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
    };
    if (typeof folder === "string" && folder.trim()) {
      const hit = pick(folder.trim());
      if (!hit) throw refuse(`${folder} isn't one of this workdesk's folders. Leave folder out to use the one you work in.`);
      return { root: hit.root, where: hit.folder };
    }
    let own = caller.worktree ? pick(caller.worktree) : undefined;
    // A folder added a moment ago: the saved workdesk doesn't list it yet.
    if (!own && caller.worktree && isDirectory(caller.worktree)) {
      this.deps.service.noteFolder(caller.workdesk, caller.worktree);
      own = this.deps.service.rootsFor(caller.workdesk).flatMap((r) => (r.place.kind === "folder" && r.place.folder === path.resolve(caller.worktree!) ? [{ root: r.root, folder: r.place.folder }] : []))[0];
    }
    if (own) return { root: own.root, where: own.folder };
    return { root: this.deps.service.fallbackRoot(caller.workdesk), where: "Not in a folder" };
  }

  /** The caller's workdesk's artifact named by id, key, title, folder name or path. */
  async find(caller: ToolCaller, ref: unknown): Promise<ArtifactSummary> {
    if (typeof ref !== "string" || !ref.trim()) throw refuse("artifact is required: its id (art_…), its folder's name, or its path");
    const want = ref.trim();
    const all = await this.deps.service.list(caller.workdesk);
    const byPath = path.isAbsolute(want) ? path.resolve(want.replace(/\/artifact\.json$/, "")) : null;
    const realPath = byPath ? (() => { try { return fs.realpathSync(byPath); } catch { return byPath; } })() : null;
    const hits = all.filter(
      (a) => a.manifest.id === want || a.key === want || a.manifest.title === want || (realPath && a.dir === realPath) || path.basename(a.dir) === want,
    );
    if (!hits.length) throw refuse(`No artifact ${JSON.stringify(want)} on your workdesk. get_artifact with no artifact lists them.`, 404);
    if (hits.length > 1) throw refuse(`${hits.length} artifacts are called ${JSON.stringify(want)}; name one by its id: ${hits.map((h) => h.manifest.id).join(", ")}`);
    return hits[0];
  }

  /** Files as the tools send them, checked; a copy only from a workdesk folder or the temp folder. */
  files(caller: ToolCaller, raw: unknown): FileSpec[] {
    if (raw == null) return [];
    if (!Array.isArray(raw)) throw refuse("files must be a list");
    if (raw.length > MAX_FILES_PER_CALL) throw refuse(`At most ${MAX_FILES_PER_CALL} files a call`);
    const sources = [
      ...this.deps.workdeskFolders(),
      ...(caller.worktree ? [caller.worktree] : []),
      os.tmpdir(),
      "/tmp",
      this.deps.service.fallbackRoot(caller.workdesk),
    ].flatMap((d) => {
      try {
        return [fs.realpathSync(d)];
      } catch {
        return [];
      }
    });
    let inline = 0;
    return raw.map((f, i): FileSpec => {
      if (!f || typeof f !== "object") throw refuse(`files[${i}] must be an object`);
      const spec = f as Record<string, unknown>;
      const rel = typeof spec.path === "string" ? spec.path.replace(/^\.\//, "") : "";
      if (!isWritableArtifactPath(rel)) throw refuse(`files[${i}].path ${JSON.stringify(spec.path)} must be a relative path inside the artifact (not artifact.json or .versions)`);
      const given = ["text", "base64", "copy_from"].filter((k) => spec[k] != null);
      if (given.length !== 1) throw refuse(`files[${i}] needs exactly one of text, base64 or copy_from`);
      if (typeof spec.text === "string") {
        inline += Buffer.byteLength(spec.text);
        if (inline > MAX_INLINE_BYTES) throw refuse("Too much inline content for one call: write big files to disk and pass copy_from");
        return { path: rel, text: spec.text };
      }
      if (typeof spec.base64 === "string") {
        inline += Math.floor(spec.base64.length * 0.75);
        if (inline > MAX_INLINE_BYTES) throw refuse("Too much inline content for one call: write big files to disk and pass copy_from");
        return { path: rel, base64: spec.base64 };
      }
      if (typeof spec.copy_from === "string") {
        let src: string;
        try {
          src = fs.realpathSync(path.resolve(caller.worktree ?? "/", spec.copy_from));
        } catch {
          throw refuse(`files[${i}].copy_from ${spec.copy_from} doesn't exist`);
        }
        if (!sources.some((s) => inside(src, s))) {
          throw refuse(`files[${i}].copy_from must be a file in one of this workdesk's folders or the temp folder`);
        }
        if (src.split(path.sep).includes(".versions")) throw refuse(`files[${i}].copy_from can't be inside an artifact's history`);
        if (!fs.statSync(src).isFile()) throw refuse(`files[${i}].copy_from must be a file`);
        return { path: rel, copyFrom: src };
      }
      throw refuse(`files[${i}] needs text, base64 or copy_from as a string`);
    });
  }

  async create(caller: ToolCaller, body: Record<string, unknown>): Promise<{ artifact: ArtifactSummary; version: ArtifactVersion; where: string }> {
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) throw refuse("title is required");
    const kind = typeof body.kind === "string" ? body.kind : undefined;
    if (kind && !(ARTIFACT_KINDS as readonly string[]).includes(kind)) throw refuse(`kind must be one of ${ARTIFACT_KINDS.join(", ")}`);
    const entry = typeof body.entry === "string" && body.entry.trim() ? body.entry.trim().replace(/^\.\//, "") : "index.html";
    if (!isWritableArtifactPath(entry)) throw refuse("entry must be a relative path inside the artifact");
    const files = this.files(caller, body.files);
    const { root, where } = this.rootFor(caller, body.folder);
    const made = await createArtifact(root, {
      title,
      kind: kind as ArtifactKind | undefined,
      entry,
      intent: typeof body.intent === "string" ? body.intent : undefined,
      files,
      by: author(caller),
      note: typeof body.note === "string" ? body.note : "Created",
    });
    const artifact = await this.deps.service.inspect(path.join(made.dir, "artifact.json"), caller.workdesk);
    if (!artifact) throw refuse("The artifact was made but Feynest can't see it", 500);
    void this.deps.thumbnail(artifact.key);
    return { artifact, version: made.version, where };
  }

  async update(caller: ToolCaller, body: Record<string, unknown>): Promise<{ artifact: ArtifactSummary; version: ArtifactVersion | null; written: number; removed: number }> {
    const found = await this.find(caller, body.artifact);
    const files = this.files(caller, body.files);
    const remove = body.remove == null ? [] : body.remove;
    if (!Array.isArray(remove) || !remove.every((r) => isWritableArtifactPath(r))) throw refuse("remove must be a list of relative paths inside the artifact");
    const written = await writeArtifactFiles(found.dir, files, remove as string[]);
    const manifest = await readManifest(found.dir);
    if (!manifest) throw refuse("Its artifact.json is gone or broken", 409);
    let changed = false;
    if (typeof body.title === "string" && body.title.trim()) {
      manifest.title = body.title.trim().slice(0, 200);
      changed = true;
    }
    if (typeof body.entry === "string" && body.entry.trim()) {
      const entry = body.entry.trim().replace(/^\.\//, "");
      if (!isWritableArtifactPath(entry)) throw refuse("entry must be a relative path inside the artifact");
      manifest.entry = entry;
      changed = true;
    }
    if (typeof body.kind === "string") {
      if (!(ARTIFACT_KINDS as readonly string[]).includes(body.kind)) throw refuse(`kind must be one of ${ARTIFACT_KINDS.join(", ")}`);
      manifest.kind = body.kind as ArtifactKind;
      changed = true;
    }
    if (typeof body.intent === "string") {
      const trimmed = body.intent.trim().slice(0, 300);
      if (trimmed) manifest.intent = trimmed;
      else delete manifest.intent;
      changed = true;
    }
    if (changed) await writeManifest(found.dir, manifest);
    const version =
      body.save_version === false ? null : await saveVersion(found.dir, { by: author(caller), note: typeof body.note === "string" ? body.note : undefined });
    const artifact = (await this.deps.service.touched(found.key)) ?? found;
    if (version) void this.deps.thumbnail(found.key);
    return { artifact, version, written, removed: remove.length };
  }

  async get(caller: ToolCaller, body: Record<string, unknown>) {
    if (body.artifact == null || body.artifact === "") {
      const all = await this.deps.service.list(caller.workdesk);
      return {
        artifacts: all.map((a) => ({
          id: a.manifest.id,
          title: a.manifest.title,
          kind: a.manifest.kind,
          dir: a.dir,
          place: a.place.kind === "folder" ? a.place.folder : "Not in a folder",
          version: a.manifest.version,
          size: a.manifest.size,
          unsaved: a.unsaved,
        })),
      };
    }
    const a = await this.find(caller, body.artifact);
    const files = await walkArtifact(a.dir);
    const versions = await listVersions(a.dir);
    return {
      id: a.manifest.id,
      dir: a.dir,
      manifest: a.manifest,
      viewer: viewerFor(a.manifest.entry),
      place: a.place.kind === "folder" ? a.place.folder : "Not in a folder",
      files: files.map((f) => ({ path: f.rel, size: f.size })),
      size: files.reduce((n, f) => n + f.size, 0),
      versions: versions.slice(-20),
      unsaved: a.unsaved,
      internet: a.manifest.allowInternet === true ? "allowed by the person" : "blocked",
      // Phase 1: nothing is published. Publishing is only ever the person's.
      published: false,
    };
  }

  async screenshot(caller: ToolCaller, body: Record<string, unknown>): Promise<{ png: Buffer; artifact: ArtifactSummary; width: number; height: number }> {
    const a = await this.find(caller, body.artifact);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const width = num(body.width) ?? 1280;
    const height = num(body.height) ?? 800;
    const theme = body.theme === "light" ? "light" : "dark";
    const version = num(body.version);
    const png = await this.deps.capture(a.key, { width, height, theme, version });
    return { png, artifact: a, width, height };
  }

  async check(
    caller: ToolCaller,
    body: Record<string, unknown>,
  ): Promise<{ report: ArtifactCheckReport; contactSheetPng: Buffer; artifact: ArtifactSummary }> {
    if (!this.deps.check) throw refuse("Artifact checks aren't available in this Feynest", 503);
    const a = await this.find(caller, body.artifact);
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    const states = Array.isArray(body.states)
      ? body.states.filter((s): s is string => typeof s === "string" && s.trim().length > 0).slice(0, 8)
      : undefined;
    const opts: ArtifactCheckOptions = {
      version: num(body.version),
      checkLight: typeof body.check_light === "boolean" ? body.check_light : undefined,
      checkPhone: typeof body.check_phone === "boolean" ? body.check_phone : undefined,
      checkTile: typeof body.check_tile === "boolean" ? body.check_tile : undefined,
      states,
      settleMs: num(body.settle_ms),
    };
    const result = await this.deps.check(a.key, opts);
    return { ...result, artifact: a };
  }

  craft(body: Record<string, unknown>): CraftBrief {
    return buildCraftBrief(body.kind);
  }
}

