// The local curator's model: Qwen3 1.7B Q4_K_M, downloaded only when the person
// asks, pinned by SHA-256 and size, resumable, kept under the app's user-data
// folder (never in the app bundle) and removable. Nothing here runs the model.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

export interface PinnedModel {
  file: string;
  url: string;
  sha256: string;
  bytes: number;
  licence: string;
  source: string;
}

/** The curator model the person chose on 3 Dec 2026 (T-43/T-50). */
export const QWEN3_CURATOR: PinnedModel = {
  file: "Qwen3-1.7B-Q4_K_M.gguf",
  url: "https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/resolve/daeb8e2/Qwen3-1.7B-Q4_K_M.gguf",
  sha256: "d2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5",
  bytes: 1_282_439_264,
  licence: "Apache-2.0",
  source: "https://huggingface.co/ggml-org/Qwen3-1.7B-GGUF/blob/daeb8e2/Qwen3-1.7B-Q4_K_M.gguf",
};

/**
 * Development only: where the evaluation copy of the model is cached, outside
 * /tmp (a restart wipes /tmp). FEYNEST_CURATOR_MODEL overrides it.
 */
export function developmentModelPath(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
  return env.FEYNEST_CURATOR_MODEL || path.join(home, "Library", "Caches", "feynest-curator-eval", QWEN3_CURATOR.file);
}

import type { ModelState, ModelStatus } from "../shared/curator";
export type { ModelState, ModelStatus };

type Fetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: "follow" }) => Promise<{
  ok: boolean; status: number; headers: { get(name: string): string | null }; body: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null;
}>;

export interface CuratorModelOptions {
  /** Where downloads go: a folder under the app's user data. */
  dir: string;
  model?: PinnedModel;
  /** Development only: an existing, verified copy to use instead of downloading. Never written or removed. */
  external?: string | null;
  fetch?: Fetch;
  /** Free bytes on the download volume. */
  free?: (dir: string) => number;
  onChange?: (status: ModelStatus) => void;
}

const HOSTS = /^https:\/\/([a-z0-9-]+\.)*(huggingface\.co|hf\.co)\//;
const MARGIN = 256 * 1024 * 1024;

async function hashFile(file: string, hash = createHash("sha256")): Promise<ReturnType<typeof createHash>> {
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer);
  return hash;
}

export class CuratorModelStore {
  private readonly model: PinnedModel;
  private current: ModelState;
  private abort: AbortController | null = null;
  private verified = new Map<string, string>(); // path -> "size:mtime" known to match the pin

  constructor(private readonly options: CuratorModelOptions) {
    this.model = options.model ?? QWEN3_CURATOR;
    this.current = { state: "absent", partial: 0 };
  }

  get file() { return path.join(this.options.dir, this.model.file); }
  private get part() { return `${this.file}.part`; }
  private partSize() { return fs.statSync(this.part, { throwIfNoEntry: false })?.size ?? 0; }
  private set(state: ModelState) {
    this.current = state;
    this.options.onChange?.(this.status());
  }

  status(): ModelStatus {
    const meta = { file: this.model.file, bytes: this.model.bytes, licence: this.model.licence };
    if (this.current.state === "downloading" || this.current.state === "verifying") return { ...this.current, ...meta };
    const ext = this.options.external;
    if (ext && fs.statSync(ext, { throwIfNoEntry: false })?.size === this.model.bytes) return { state: "ready", path: ext, external: true, ...meta };
    if (fs.statSync(this.file, { throwIfNoEntry: false })?.size === this.model.bytes) return { state: "ready", path: this.file, external: false, ...meta };
    if (this.current.state === "failed") return { ...this.current, partial: this.partSize(), ...meta };
    return { state: "absent", partial: this.partSize(), ...meta };
  }

  /** The verified model path, or null. Hashes once per file size and mtime. */
  async ready(): Promise<string | null> {
    const s = this.status();
    if (s.state !== "ready") return null;
    const stat = fs.statSync(s.path, { throwIfNoEntry: false });
    if (!stat) return null;
    const key = `${stat.size}:${stat.mtimeMs}`;
    if (this.verified.get(s.path) === key) return s.path;
    const digest = (await hashFile(s.path)).digest("hex");
    if (digest !== this.model.sha256) {
      if (!s.external) fs.rmSync(s.path, { force: true });
      this.set({ state: "failed", reason: "The model on disk doesn't match its pinned SHA-256; it was removed", partial: this.partSize() });
      return null;
    }
    this.verified.set(s.path, key);
    return s.path;
  }

  /** Downloads (or resumes) the pinned model. Only ever called from a click. */
  async download(): Promise<ModelStatus> {
    if (this.abort) return this.status();
    if (this.status().state === "ready") return this.status();
    if (!HOSTS.test(this.model.url)) return this.fail("The model URL isn't on the pinned host");
    const fetcher = this.options.fetch ?? (globalThis.fetch as unknown as Fetch);
    fs.mkdirSync(this.options.dir, { recursive: true, mode: 0o700 });
    let have = this.partSize();
    if (have > this.model.bytes) { fs.rmSync(this.part, { force: true }); have = 0; }
    const free = this.options.free?.(this.options.dir) ?? fs.statfsSync(this.options.dir).bavail * fs.statfsSync(this.options.dir).bsize;
    if (free < this.model.bytes - have + MARGIN) return this.fail(`Not enough disk space: needs ${Math.ceil((this.model.bytes - have + MARGIN) / 1024 ** 2)} MB free`);
    const abort = new AbortController();
    this.abort = abort;
    this.set({ state: "downloading", received: have, total: this.model.bytes });
    try {
      if (have < this.model.bytes) {
        const res = await fetcher(this.model.url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: abort.signal, redirect: "follow" });
        if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
        // A server that ignores Range sends the whole file: start over.
        if (have && res.status !== 206) { fs.rmSync(this.part, { force: true }); have = 0; }
        const out = fs.createWriteStream(this.part, { flags: have ? "a" : "w", mode: 0o600 });
        let received = have, last = 0;
        try {
          for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
            if (abort.signal.aborted) throw new Error("Download cancelled");
            received += chunk.byteLength;
            if (received > this.model.bytes) throw new Error("Download is larger than the pinned model");
            if (!out.write(chunk)) await new Promise<void>((r) => out.once("drain", r));
            if (received - last >= 8 * 1024 * 1024) { last = received; this.set({ state: "downloading", received, total: this.model.bytes }); }
          }
        } finally { await new Promise<void>((r) => out.end(r)); }
        if (abort.signal.aborted) throw new Error("Download cancelled");
        if (received !== this.model.bytes) throw new Error(`Download ended early (${received} of ${this.model.bytes} bytes); it will resume`);
      }
      this.set({ state: "verifying" });
      const digest = (await hashFile(this.part)).digest("hex");
      if (digest !== this.model.sha256) {
        fs.rmSync(this.part, { force: true });
        throw new Error("Digest mismatch: the download doesn't match the pinned SHA-256 and was deleted");
      }
      fs.renameSync(this.part, this.file);
      const stat = fs.statSync(this.file);
      this.verified.set(this.file, `${stat.size}:${stat.mtimeMs}`);
      this.current = { state: "absent", partial: 0 };
      this.set(this.status());
      return this.status();
    } catch (error) {
      const reason = abort.signal.aborted ? "Download cancelled; it will resume" : error instanceof Error ? error.message : "Download failed";
      return this.fail(reason);
    } finally { this.abort = null; }
  }

  cancel(): boolean {
    if (!this.abort) return false;
    this.abort.abort();
    return true;
  }

  /** Removes the downloaded model and any partial download. A development copy is never touched. */
  remove(): ModelStatus {
    this.abort?.abort();
    fs.rmSync(this.part, { force: true });
    fs.rmSync(this.file, { force: true });
    this.verified.delete(this.file);
    this.current = { state: "absent", partial: 0 };
    this.set(this.status());
    return this.status();
  }

  private fail(reason: string): ModelStatus {
    this.set({ state: "failed", reason, partial: this.partSize() });
    return this.status();
  }
}
