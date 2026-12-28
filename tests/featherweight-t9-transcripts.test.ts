import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

import {
  BLOB_SENTINEL_PREFIX,
  TranscriptSizeLimitError,
  ZSTD_MAGIC,
  blobPathForHash,
  compressZstd,
  decompressZstd,
  dedupeTranscriptText,
  isZstdBuffer,
  migrateTranscriptFile,
  planTranscriptMigration,
  readTranscriptBytes,
  readTranscriptBytesDetailed,
  readTranscriptText,
  readTranscriptTextDetailed,
  resolveTranscriptPath,
  restoreTranscriptText,
  sha256Hex,
  storeBlobAtomic,
  writeTranscriptText,
} from "../electron/transcript-codec";
import { TranscriptKeeper } from "../electron/transcript-keeper";
import { HistoryService } from "../electron/history-service";
import { HistoryPolicy } from "../electron/history-policy";
import { CaptureService } from "../electron/capture-service";
import { EpisodeStore } from "../electron/episode-store";
import { EpisodeService } from "../electron/episode-service";
import { MemoryStore } from "../electron/memory-store";
import { MemoryCuratorController } from "../electron/memory-curator";
import { readRunTranscript, resolveRunTranscriptPath } from "../electron/run-tracker";
import { readRecordedSessions } from "../electron/memory-search/sessions.ts";
import {
  exportRecord,
  exportTranscriptToDir,
  filesForScope,
  readExportTranscript,
  readRecordFilesFromDir,
  resolveExportTranscriptPath,
} from "../shared/record-export";
import { BrowserObservationStore } from "../electron/browser-observation-store";
import {
  BrowserPartitionStore,
  partitionsRootFor,
  resolvePartitionCacheDir,
} from "../electron/browser-partition-store";
import { partitionDirNameForIdentity } from "../shared/browser-partition-registry";
import { pruneMacUpdaterCache, updateMacUpdaterCache } from "../electron/mac-updater";
import { makeTask } from "../shared/task-ops";

function scratchDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `feynest-fw-t9-${prefix}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** Deterministic high-entropy synthetic image bytes with real PNG or JPEG magic headers. */
function makeSyntheticImage(kind: "png" | "jpeg", seed: string, byteLength: number): Buffer {
  const header =
    kind === "png"
      ? Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      : Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const chunks: Buffer[] = [header];
  let total = header.length;
  let counter = 0;
  while (total < byteLength) {
    const block = createHash("sha256").update(`${seed}:${counter++}`).digest();
    chunks.push(block);
    total += block.length;
  }
  return Buffer.concat(chunks, byteLength);
}

function directoryBytes(dir: string): number {
  let total = 0;
  if (!fs.existsSync(dir)) return 0;
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  };
  walk(dir);
  return total;
}

test("zstd compress/decompress round-trips UTF-8 and binary buffers with exact SHA-256 identity", () => {
  const sampleLines = Array.from({ length: 200 }, (_, i) =>
    JSON.stringify({
      type: i % 2 === 0 ? "user" : "assistant",
      timestamp: `2026-12-28T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      message: {
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}: repeated structured JSONL transcript payload with unicode 日本語 café 🚀 and literal ${BLOB_SENTINEL_PREFIX}esc:sentinel`,
      },
    }),
  ).join("\n") + "\n";

  const originalBuf = Buffer.from(sampleLines, "utf8");
  const originalHash = sha256Hex(originalBuf);

  const compressed = compressZstd(originalBuf);
  assert.equal(isZstdBuffer(compressed), true, "compressed output starts with zstd magic 0x28 B5 2F FD");
  assert.deepEqual(compressed.subarray(0, 4), ZSTD_MAGIC);
  assert.ok(compressed.length < originalBuf.length / 4, `expected strong compression on JSONL (${originalBuf.length} -> ${compressed.length})`);

  const restored = decompressZstd(compressed);
  assert.equal(sha256Hex(restored), originalHash);
  assert.equal(restored.equals(originalBuf), true);

  // Output cap guard rejects oversized decompression payloads cleanly.
  assert.throws(() => decompressZstd(compressed, { maxOutputBytes: 64 }), /limit|larger/i);
});

test("image deduplication across 3 synthetic transcripts achieves >= 2.5x disk savings and 100% SHA-256 round-trip", (t) => {
  const root = scratchDir(t, "dedupe-3x");
  const plainDir = path.join(root, "plain");
  const compressedDir = path.join(root, "record", "transcripts", "claude");
  const blobsDir = path.join(root, "record", "transcripts", "blobs");
  fs.mkdirSync(plainDir, { recursive: true });
  fs.mkdirSync(compressedDir, { recursive: true });

  // High-entropy screenshots (incompressible on their own, so savings come from SHA-256 dedupe + zstd).
  const shotA = makeSyntheticImage("png", "desktop-screenshot-A", 48 * 1024).toString("base64");
  const shotB = makeSyntheticImage("jpeg", "browser-capture-B", 48 * 1024).toString("base64");
  const shotC = makeSyntheticImage("png", "canvas-view-C", 36 * 1024).toString("base64");

  const originals: Array<{ name: string; content: string; sha256: string }> = [];

  for (let i = 1; i <= 3; i++) {
    const lines = [
      JSON.stringify({
        type: "user",
        timestamp: `2026-12-28T11:0${i}:00.000Z`,
        cwd: "/repo/feynest",
        message: {
          role: "user",
          content: [
            { type: "text", text: `Inspect screenshot batch ${i} and note ${BLOB_SENTINEL_PREFIX}sha256:${"a".repeat(64)}:b64__ literal` },
            { type: "image_url", image_url: { url: `data:image/png;base64,${shotA}` } },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: `2026-12-28T11:0${i}:10.000Z`,
        message: {
          role: "assistant",
          content: [
            { type: "text", text: `Reviewing browser capture and Anthropic image block in session ${i}. `.repeat(20) },
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: shotB } },
            { type: "image", source: { type: "base64", media_type: "image/png", data: shotA } },
          ],
        },
      }),
      JSON.stringify({
        type: "user",
        timestamp: `2026-12-28T11:0${i}:20.000Z`,
        message: {
          role: "user",
          content: `Preview attached: data:image/png;base64,${shotC} and repeat data:image/jpeg;base64,${shotB}`,
        },
      }),
    ].join("\n") + "\n";

    const name = `session-${i}.jsonl`;
    fs.writeFileSync(path.join(plainDir, name), lines, "utf8");
    const written = writeTranscriptText(path.join(compressedDir, name), lines, {
      compress: true,
      dedupe: true,
      blobsDir,
    });
    assert.ok(written.blobsExtracted >= 5, `expected all 5 embedded images extracted for ${name}`);
    originals.push({ name, content: lines, sha256: sha256Hex(Buffer.from(lines, "utf8")) });
  }

  const plainBytes = directoryBytes(plainDir);
  const compressedPlusBlobsBytes = directoryBytes(path.join(root, "record", "transcripts"));
  const ratio = plainBytes / compressedPlusBlobsBytes;

  console.log(
    `T9 synthetic 3-transcript compression+dedupe: plain=${plainBytes}B, compressed+blobs=${compressedPlusBlobsBytes}B, ratio=${ratio.toFixed(2)}x`,
  );
  assert.ok(ratio >= 2.5, `expected >= 2.5x disk savings, got ${ratio.toFixed(2)}x (${plainBytes}B -> ${compressedPlusBlobsBytes}B)`);

  // Exactly 3 unique immutable blob files stored under blobs/sha256/<2-char>/<sha256>.
  const storedBlobFiles: string[] = [];
  const shaRoot = path.join(blobsDir, "sha256");
  for (const prefix of fs.readdirSync(shaRoot)) {
    assert.match(prefix, /^[0-9a-f]{2}$/);
    for (const digest of fs.readdirSync(path.join(shaRoot, prefix))) {
      assert.match(digest, /^[0-9a-f]{64}$/);
      assert.equal(digest.slice(0, 2), prefix);
      storedBlobFiles.push(digest);
    }
  }
  assert.equal(storedBlobFiles.length, 3, "only 3 unique blobs stored across 15 embedded image instances");

  // Verify 100% SHA-256 byte-for-byte restoration for all 3 transcripts (including literal sentinel text).
  for (const orig of originals) {
    const resolved = resolveTranscriptPath(path.join(compressedDir, orig.name));
    assert.equal(resolved, path.join(compressedDir, `${orig.name}.zst`));
    const restoredBytes = readTranscriptBytes(path.join(compressedDir, orig.name), { blobsDir, strictBlobs: true });
    assert.equal(sha256Hex(restoredBytes), orig.sha256, `SHA-256 mismatch restoring ${orig.name}`);
    assert.equal(restoredBytes.toString("utf8"), orig.content);
  }
});

test("missing or corrupt blobs degrade gracefully without crashing and preserve sentinel refs", (t) => {
  const root = scratchDir(t, "blob-errors");
  const blobsDir = path.join(root, "blobs");
  const imgA = makeSyntheticImage("png", "missing-test", 8 * 1024).toString("base64");
  const imgB = makeSyntheticImage("jpeg", "corrupt-test", 8 * 1024).toString("base64");
  const text = JSON.stringify({
    a: `data:image/png;base64,${imgA}`,
    b: `data:image/jpeg;base64,${imgB}`,
  });

  const deduped = dedupeTranscriptText(text, blobsDir);
  assert.equal(deduped.hashes.length, 2);

  // Delete blob A, corrupt blob B.
  const [hashA, hashB] = deduped.hashes;
  fs.unlinkSync(blobPathForHash(blobsDir, hashA));
  fs.writeFileSync(blobPathForHash(blobsDir, hashB), Buffer.from("corrupted-bytes"));

  const restored = restoreTranscriptText(deduped.text, blobsDir);
  assert.equal(restored.restoredCount, 0);
  assert.equal(restored.issues.length, 2);
  assert.deepEqual(restored.issues.map((i) => i.code).sort(), ["corrupt", "missing"]);
  assert.ok(restored.text.includes(`${BLOB_SENTINEL_PREFIX}sha256:${hashA}:b64__`), "missing blob ref preserved");
  assert.ok(restored.text.includes(`${BLOB_SENTINEL_PREFIX}sha256:${hashB}:b64__`), "corrupt blob ref preserved");
  // Preserved sentinel keeps JSON valid!
  assert.doesNotThrow(() => JSON.parse(restored.text));

  // Strict mode surfaces a clear error.
  assert.throws(() => restoreTranscriptText(deduped.text, blobsDir, { strictBlobs: true }), /Failed to restore 2 transcript blob/);
});

test("dual-format reader & TranscriptKeeper flag gating (false -> plain, true -> .zst + deduped blobs)", async (t) => {
  const root = scratchDir(t, "flag-gate");
  const srcDir = path.join(root, "src");
  const recordDir = path.join(root, "record");
  fs.mkdirSync(srcDir, { recursive: true });

  const shot = makeSyntheticImage("png", "keeper-shot", 16 * 1024).toString("base64");
  const plainSrc = path.join(srcDir, "sess-plain.jsonl");
  const zstSrc = path.join(srcDir, "sess-zst.jsonl");
  const rawLine = (id: string) =>
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-28T12:00:00.000Z",
      cwd: "/fixture/repo",
      message: {
        role: "user",
        content: [
          { type: "text", text: `hello ${id}; password: hunter2` },
          { type: "image_url", image_url: { url: `data:image/png;base64,${shot}` } },
        ],
      },
    }) + "\n";

  fs.writeFileSync(plainSrc, rawLine("plain"), "utf8");
  fs.writeFileSync(zstSrc, rawLine("zst"), "utf8");

  // Default (compressedTranscripts: false) writes plain .jsonl.
  const prevEnv = process.env.FEYNEST_FW_COMPRESSED_TRANSCRIPTS;
  delete process.env.FEYNEST_FW_COMPRESSED_TRANSCRIPTS;
  t.after(() => {
    if (prevEnv === undefined) delete process.env.FEYNEST_FW_COMPRESSED_TRANSCRIPTS;
    else process.env.FEYNEST_FW_COMPRESSED_TRANSCRIPTS = prevEnv;
  });

  const plainKeeper = new TranscriptKeeper(recordDir);
  assert.equal(plainKeeper.isCompressionEnabled(), false);
  await plainKeeper.keep([{ provider: "claude", sessionId: "sess-plain", sessionFile: plainSrc }]);
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/sess-plain.jsonl")), true);
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/sess-plain.jsonl.zst")), false);

  // Flag enabled (compressedTranscripts: true) writes .jsonl.zst + deduped blobs.
  const zstKeeper = new TranscriptKeeper(recordDir, { compressedTranscripts: true });
  assert.equal(zstKeeper.isCompressionEnabled(), true);
  await zstKeeper.keep([{ provider: "claude", sessionId: "sess-zst", sessionFile: zstSrc }]);
  const zstFile = path.join(recordDir, "transcripts/claude/sess-zst.jsonl.zst");
  assert.equal(fs.existsSync(zstFile), true);
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/sess-zst.jsonl")), false);
  assert.equal(fs.statSync(zstFile).mode & 0o777, 0o600);
  assert.equal(isZstdBuffer(fs.readFileSync(zstFile)), true);

  // Dual-format reader reads BOTH sessions transparently from the mixed directory.
  const readPlain = plainKeeper.read("claude", "sess-plain")!;
  const readZst = plainKeeper.read("claude", "sess-zst")!;
  assert.ok(readPlain.includes("[masked:password]") && !readPlain.includes("hunter2"));
  assert.ok(readZst.includes("[masked:password]") && !readZst.includes("hunter2"));
  assert.ok(readZst.includes(`data:image/png;base64,${shot}`), "image restored byte-for-byte on read");

  // Env flag override works too.
  process.env.FEYNEST_FW_COMPRESSED_TRANSCRIPTS = "1";
  assert.equal(new TranscriptKeeper(recordDir).isCompressionEnabled(), true);
});

test("EpisodeService, memory-search sessions, RunTracker, and record-export work identically across plain and .zst transcripts", async (t) => {
  const root = scratchDir(t, "consumers");
  const recordDir = path.join(root, "record");
  const start = "2026-12-28T10:00:00.000Z";
  const end = "2026-12-28T10:10:00.000Z";

  const capture = new CaptureService(recordDir, undefined, { harnessOf: () => "claude" });
  capture.record({ kind: "run_started", run_id: "run-zst", goal: "verify compressed pipeline", started_by: "user" }, "desk-a", new Date(start), { taskId: "run-zst" });
  capture.record({ kind: "session", node: "terminal:agent", provider: "claude", session_id: "s-zst" }, "desk-a", new Date(start), { taskId: "run-zst" });
  capture.record(
    {
      kind: "run_ended",
      run_id: "run-zst",
      reason: "ended",
      by: "user",
      transcripts: [{ node: "terminal:agent", provider: "claude", session_id: "s-zst", path: "transcripts/claude/s-zst.jsonl" }],
    },
    "desk-a",
    new Date(end),
    { taskId: "run-zst" },
  );

  const shot = makeSyntheticImage("png", "consumer-shot", 12 * 1024).toString("base64");
  const nativeSrc = path.join(root, "native-zst.jsonl");
  const transcriptLines = [
    { type: "user", timestamp: start, cwd: "/nonexistent-repo", message: { role: "user", content: [{ type: "text", text: "neon retrieval compressed query" }, { type: "image_url", image_url: { url: `data:image/png;base64,${shot}` } }] } },
    { type: "assistant", timestamp: end, cwd: "/nonexistent-repo", message: { role: "assistant", content: "WebFetch https://example.test verified" } },
  ].map((row) => JSON.stringify(row)).join("\n") + "\n";
  fs.writeFileSync(nativeSrc, transcriptLines, "utf8");

  const keeper = new TranscriptKeeper(recordDir, { compressedTranscripts: true });
  await keeper.keep([{ provider: "claude", sessionId: "s-zst", sessionFile: nativeSrc }]);
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/s-zst.jsonl.zst")), true);
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/s-zst.jsonl")), false);

  // 1. EpisodeService reads compressed transcript & detects turns + webTainted.
  const episodesStore = new EpisodeStore(path.join(root, "episodes"));
  const episodeService = new EpisodeService(recordDir, episodesStore);
  const task = makeTask({ title: "Compressed task", folder: "/nonexistent-repo" }, { id: "t-zst", n: 1, workdesk: "desk-a" }, { at: start, by: "user", newId: () => "l1" });
  task.tries = [{ id: "try-1", n: 1, part: null, terminal: "agent", name: "Ada", state: "reported", at: start, ended: end, worktree: "/nonexistent-repo" }];
  const [ep] = episodeService.task(task, new Date(end));
  assert.ok(ep.evidence.includes("transcript:claude:s-zst#1-2"), `expected turns 1-2 in evidence: ${JSON.stringify(ep.evidence)}`);
  assert.equal(ep.webTainted, true);

  // 2. memory-search readRecordedSessions indexes compressed transcript identically.
  const searchResult = await readRecordedSessions(recordDir);
  assert.equal(searchResult.problem, null);
  assert.deepEqual(searchResult.chunks.map((c) => c.id), ["session:claude:s-zst#0"]);
  assert.match(searchResult.chunks[0].text, /neon retrieval compressed query/);

  // 3. RunTracker helpers resolve & restore compressed transcript byte-for-byte.
  assert.equal(
    resolveRunTranscriptPath(recordDir, { provider: "claude", session_id: "s-zst" }),
    path.join(recordDir, "transcripts/claude/s-zst.jsonl.zst"),
  );
  const runRead = readRunTranscript(recordDir, { path: "transcripts/claude/s-zst.jsonl" });
  assert.equal(runRead, transcriptLines);

  // 4. record-export reads compressed transcripts + restores blobs byte-for-byte and supports .jsonl.zst day files.
  const exportedRead = readExportTranscript(recordDir, "transcripts/claude/s-zst.jsonl", { strictBlobs: true });
  assert.ok(exportedRead);
  assert.equal(exportedRead.compressed, true);
  assert.equal(exportedRead.restoredBlobs, 1);
  assert.equal(exportedRead.text, transcriptLines);

  const outDir = path.join(root, "exported");
  const exportedFile = exportTranscriptToDir(recordDir, outDir, "transcripts/claude/s-zst.jsonl", { strictBlobs: true });
  assert.equal(exportedFile.exported, true);
  assert.equal(fs.readFileSync(exportedFile.targetPath, "utf8"), transcriptLines);

  // Also verify exportRecord + readRecordFilesFromDir with a compressed day file.
  const dayJsonl = path.join(recordDir, "2026-12-28.jsonl");
  const migratedDay = migrateTranscriptFile(dayJsonl, { dedupe: false });
  assert.equal(migratedDay.status, "migrated");
  assert.deepEqual(filesForScope(["2026-12-28.jsonl.zst"], { run: "run-zst" }), ["2026-12-28.jsonl.zst"]);
  const dayFiles = readRecordFilesFromDir(recordDir, { run: "run-zst" });
  const { entries } = exportRecord(dayFiles, { run: "run-zst" });
  assert.equal(entries.length, 3);
});

test("HistoryService enforces strict bounded LRU cache/scan caps under heavy history and handles .zst transcripts", async (t) => {
  const root = scratchDir(t, "history-bound");
  const recordDir = path.join(root, "record");
  fs.mkdirSync(recordDir, { recursive: true });

  // Write 20 daily files × 100 entries = 2,000 entries (~600 KB total).
  for (let day = 1; day <= 20; day++) {
    const dayStr = `2026-12-${String(day).padStart(2, "0")}`;
    const lines: string[] = [];
    for (let i = 0; i < 100; i++) {
      const at = `${dayStr}T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`;
      lines.push(
        JSON.stringify({
          schema_version: 2,
          kind: "prompt",
          actor: "terminal:a",
          session: null,
          text: `History entry day ${day} item ${i} ${"x".repeat(200)}`,
          event_id: `ev-${day}-${i}`,
          at,
          canvas: "wd",
          task_id: `run-${day}-${Math.floor(i / 10)}`,
          session_id: null,
          actor_identity: { kind: "user", ref: "user" },
          node_ref: "terminal:a",
          input_refs: [],
          output_refs: [],
          evidence: [],
          intent: "decision",
          privacy_scope: "workspace",
          provenance: { method: "main", source_schema_version: 2 },
        }),
      );
    }
    fs.writeFileSync(path.join(recordDir, `${dayStr}.jsonl`), lines.join("\n") + "\n", "utf8");
  }

  // Also store a compressed transcript so we verify HistoryService.readTranscript + forget recovery on .zst.
  const nativeSrc = path.join(root, "native.jsonl");
  fs.writeFileSync(nativeSrc, '{"type":"user","timestamp":"2026-12-20T10:00:00.000Z","message":{"role":"user","content":"ZST HISTORY"}}\n');
  await new TranscriptKeeper(recordDir, { compressedTranscripts: true }).keep([
    { provider: "claude", sessionId: "hist-zst", sessionFile: nativeSrc },
  ]);

  const policy = new HistoryPolicy(recordDir);
  const memory = new MemoryStore(path.join(root, "memory"), path.join(root, "no-native"), () => null);
  const curator = new MemoryCuratorController(memory, { actor: () => "you", episodeAvailable: (e) => policy.episodeAllowed(e) });
  const episodes = new EpisodeStore(path.join(root, "episodes"), (e) => policy.episodeAllowed(e));

  const maxCacheBytes = 80 * 1024;
  const maxCacheEntries = 250;
  const maxScanBytes = 120 * 1024;
  const maxScanEntries = 350;

  const service = new HistoryService({
    recordDir,
    episodes,
    tasks: () => [],
    curator: () => curator,
    memory,
    cancel: () => {},
    whenIdle: async () => {},
    maxRecordCacheBytes: maxCacheBytes,
    maxRecordCacheEntries: maxCacheEntries,
    maxRecordScanBytes: maxScanBytes,
    maxRecordScanEntries: maxScanEntries,
  });

  const snapshot = service.list("wd");
  const stats = service.cacheStats();
  assert.ok(stats.bytes <= maxCacheBytes, `cached bytes ${stats.bytes} exceeded cap ${maxCacheBytes}`);
  assert.ok(stats.entries <= maxCacheEntries, `cached entries ${stats.entries} exceeded cap ${maxCacheEntries}`);
  assert.equal(stats.lastScanTruncated, true, "heavy history cleanly hit bounded scan cap");
  assert.equal(snapshot.truncated, true);
  // Newest days are preserved first while oldest days are bounded out.
  assert.ok(snapshot.items.some((item) => item.id.startsWith("run:run-20-")), "newest day runs are kept when capped");
  assert.equal(snapshot.items.some((item) => item.id.startsWith("run:run-1-")), false, "oldest day runs are capped out");

  // HistoryService transparently reads .zst transcripts.
  assert.match(service.readTranscript("claude", "hist-zst") ?? "", /ZST HISTORY/);

  // Restart recovery cleanly deletes denied .zst transcripts while leaving blobs dir untouched.
  policy.deny(["session:claude:hist-zst"]);
  new HistoryService({
    recordDir,
    episodes,
    tasks: () => [],
    curator: () => curator,
    memory,
    cancel: () => {},
    whenIdle: async () => {},
  });
  assert.equal(fs.existsSync(path.join(recordDir, "transcripts/claude/hist-zst.jsonl.zst")), false);
});

test("BrowserObservationStore enforces strict LRU in-memory bounds and disk trimming", (t) => {
  const root = scratchDir(t, "obs-bounds");
  const store = new BrowserObservationStore({
    rootDir: root,
    maxInMemoryProfiles: 4,
    maxInMemoryBytes: 4_096,
    maxFileBytes: 4_096,
    maxTotalBytes: 8_192,
  });

  // Record 25 distinct profiles with 1 KB page texts each.
  for (let i = 0; i < 25; i++) {
    const profileId = `identity-${i}`;
    const outcome = store.record(profileId, {
      type: "page_text",
      url: `https://example.test/page/${i}`,
      title: `Page ${i}`,
      text: `body-${i}-` + "a".repeat(900),
      truncated: false,
      at: 1000 + i,
    });
    assert.equal(outcome.written, true);
  }

  const stats = store.cacheStats();
  assert.ok(stats.profiles <= 4, `in-memory profiles ${stats.profiles} exceeded cap 4`);
  assert.ok(stats.bytes <= 4_096, `in-memory bytes ${stats.bytes} exceeded cap 4096`);

  // Write many distinct entries to one profile to verify automatic disk file trimming.
  for (let j = 0; j < 20; j++) {
    store.record("identity-heavy", {
      type: "page_text",
      url: `https://example.test/heavy/${j}`,
      title: `Heavy ${j}`,
      text: `heavy-entry-${j}-` + String(j).repeat(350),
      truncated: false,
      at: 5000 + j,
    });
  }
  const heavyFile = store.fileFor("identity-heavy");
  const heavySize = fs.statSync(heavyFile).size;
  assert.ok(heavySize <= 4_096, `expected trimmed observation file <= 4096 bytes, got ${heavySize}`);
  // Every surviving line after front-trimming must still be valid JSONL.
  const lines = fs.readFileSync(heavyFile, "utf8").trim().split("\n");
  assert.ok(lines.length > 0);
  for (const line of lines) assert.doesNotThrow(() => JSON.parse(line));

  const pruneReport = store.prune({ maxTotalBytes: 4_096 });
  assert.ok(pruneReport.freedBytes > 0);
  assert.ok(store.summary().totalBytes <= 4_096);
});

test("BrowserPartitionStore.pruneCaches bounds ephemeral caches without deleting active profiles or cookies/logins", (t) => {
  const userDataDir = scratchDir(t, "partition-cache");
  const partitionsRoot = partitionsRootFor(userDataDir);
  const activeId = "identity-active-profile";
  const idleId = "identity-idle-profile";

  const seedProfile = (id: string, cacheBytes: number) => {
    const dir = path.join(partitionsRoot, partitionDirNameForIdentity(id));
    fs.mkdirSync(path.join(dir, "Network"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Cache", "Cache_Data"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Code Cache", "js"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Network", "Cookies"), "SIGNED_IN_COOKIE_TOKEN");
    fs.writeFileSync(path.join(dir, "Login Data"), "SAVED_LOGIN_SQLITE");
    fs.writeFileSync(path.join(dir, "Cache", "Cache_Data", "f_000001"), "c".repeat(cacheBytes));
    fs.writeFileSync(path.join(dir, "Code Cache", "js", "script.bin"), "j".repeat(Math.floor(cacheBytes / 2)));
    return dir;
  };

  const activeDir = seedProfile(activeId, 8_000);
  const idleDir = seedProfile(idleId, 8_000);

  // Allowlist rejects non-cache directories like Cookies / Network / Login Data.
  assert.throws(() => resolvePartitionCacheDir(partitionsRoot, idleId, "Network"), /non-cache/);
  assert.throws(() => resolvePartitionCacheDir(partitionsRoot, idleId, "Cookies"), /non-cache/);
  assert.throws(() => resolvePartitionCacheDir(partitionsRoot, idleId, "Login Data"), /non-cache/);

  const store = new BrowserPartitionStore({
    userDataDir,
    isPartitionInUse: (id) => id === activeId,
  });
  store.register(activeId, { origin: "session" });
  store.register(idleId, { origin: "session" });

  const report = store.pruneCaches({ maxCacheBytesPerPartition: 5_000, maxTotalCacheBytes: 5_000 });
  assert.deepEqual(report.skippedInUse, [activeId]);
  assert.ok(report.freedBytes >= 8_000);
  assert.ok(report.remainingCacheBytes <= 5_000);

  // Active profile's cache AND cookies/logins remain 100% untouched.
  assert.equal(fs.existsSync(path.join(activeDir, "Cache", "Cache_Data", "f_000001")), true);
  assert.equal(fs.readFileSync(path.join(activeDir, "Network", "Cookies"), "utf8"), "SIGNED_IN_COOKIE_TOKEN");

  // Idle profile's oversized Cache was pruned, while Cookies & Login Data stay 100% intact!
  assert.equal(fs.existsSync(path.join(idleDir, "Cache")), false);
  assert.equal(fs.readFileSync(path.join(idleDir, "Network", "Cookies"), "utf8"), "SIGNED_IN_COOKIE_TOKEN");
  assert.equal(fs.readFileSync(path.join(idleDir, "Login Data"), "utf8"), "SAVED_LOGIN_SQLITE");
});

test("pruneMacUpdaterCache bounds stale/oversized updater cache while preserving active downloads and pending updates", (t) => {
  const userDataDir = scratchDir(t, "updater-cache");
  const cacheDir = path.join(userDataDir, "update-cache");
  const pendingDir = path.join(userDataDir, "pending-update");
  const tempDir = path.join(userDataDir, "pending-update-tmp");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(pendingDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });

  fs.writeFileSync(path.join(cacheDir, "update.zip"), "z".repeat(10_000));
  fs.writeFileSync(path.join(cacheDir, "current.blockmap"), "b".repeat(500));
  fs.writeFileSync(path.join(cacheDir, "stale.tmp"), "t".repeat(1_000));
  fs.writeFileSync(path.join(pendingDir, "state.json"), '{"version":"9.9.9"}');
  fs.writeFileSync(path.join(tempDir, "partial.zip"), "p".repeat(2_000));

  // While a download is in progress, NOTHING is pruned.
  const skipped = pruneMacUpdaterCache({
    userDataDir,
    downloadInProgress: true,
    maxCacheBytes: 1_000,
  });
  assert.equal(skipped.skipped, true);
  assert.equal(fs.existsSync(tempDir), true);
  assert.equal(fs.existsSync(path.join(cacheDir, "update.zip")), true);

  // When idle, abandoned temp dir, stray tmp files, and oversized cache are pruned; pending-update/ stays intact!
  const pruned = pruneMacUpdaterCache({
    userDataDir,
    downloadInProgress: false,
    installInProgress: false,
    maxCacheBytes: 4_000,
  });
  assert.equal(pruned.skipped, false);
  assert.equal(pruned.removedTempDir, true);
  assert.ok(pruned.removedFiles.includes("stale.tmp"));
  assert.ok(pruned.removedFiles.includes("update.zip"));
  assert.ok(pruned.removedFiles.includes("current.blockmap"));
  assert.ok(pruned.freedBytes >= 13_500);
  assert.equal(pruned.remainingCacheBytes, 0);
  assert.equal(fs.existsSync(tempDir), false);
  assert.equal(fs.readFileSync(path.join(pendingDir, "state.json"), "utf8"), '{"version":"9.9.9"}');
});

test("planTranscriptMigration dry-run and verified atomic migrateTranscriptFile in a temp directory", (t) => {
  const root = scratchDir(t, "migration");
  const transcriptsDir = path.join(root, "transcripts");
  const claudeDir = path.join(transcriptsDir, "claude");
  const codexDir = path.join(transcriptsDir, "codex");
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });

  const sharedPng = makeSyntheticImage("png", "migrate-shared", 32 * 1024).toString("base64");
  const file1 = path.join(claudeDir, "s1.jsonl");
  const file2 = path.join(codexDir, "s2.jsonl");
  const content1 = JSON.stringify({ type: "user", img: `data:image/png;base64,${sharedPng}`, note: "session 1" }) + "\n";
  const content2 = JSON.stringify({ type: "user", img: `data:image/png;base64,${sharedPng}`, note: "session 2" }) + "\n";
  fs.writeFileSync(file1, content1, "utf8");
  fs.writeFileSync(file2, content2, "utf8");

  const hash1 = sha256Hex(Buffer.from(content1, "utf8"));
  const hash2 = sha256Hex(Buffer.from(content2, "utf8"));

  // Dry-run plan touches zero files.
  const plan = planTranscriptMigration(transcriptsDir);
  assert.equal(plan.candidates.length, 2);
  assert.equal(plan.alreadyCompressedCount, 0);
  assert.equal(plan.totalPlainBytes, Buffer.byteLength(content1) + Buffer.byteLength(content2));
  assert.equal(fs.existsSync(file1), true);
  assert.equal(fs.existsSync(`${file1}.zst`), false);

  // Dry-run single file also touches nothing.
  const dryRes = migrateTranscriptFile(file1, { dryRun: true });
  assert.equal(dryRes.status, "dry-run");
  assert.equal(dryRes.verifiedSha256, hash1);
  assert.equal(fs.existsSync(`${file1}.zst`), false);
  assert.equal(fs.existsSync(file1), true);

  // Verified atomic migration of both files.
  const m1 = migrateTranscriptFile(file1);
  const m2 = migrateTranscriptFile(file2);
  assert.equal(m1.status, "migrated");
  assert.equal(m1.originalSha256, hash1);
  assert.equal(m1.verifiedSha256, hash1);
  assert.equal(m1.blobsCreated, 1);
  assert.equal(m1.originalRemoved, true);

  assert.equal(m2.status, "migrated");
  assert.equal(m2.originalSha256, hash2);
  assert.equal(m2.verifiedSha256, hash2);
  assert.equal(m2.blobsCreated, 0, "second file reuses deduplicated blob");
  assert.equal(m2.blobsReused, 1);
  assert.equal(m2.originalRemoved, true);

  assert.equal(fs.existsSync(file1), false);
  assert.equal(fs.existsSync(file2), false);
  assert.equal(fs.existsSync(`${file1}.zst`), true);
  assert.equal(fs.existsSync(`${file2}.zst`), true);

  // Re-reading both migrated files produces exact original SHA-256 bytes.
  assert.equal(sha256Hex(readTranscriptBytes(file1, { strictBlobs: true })), hash1);
  assert.equal(sha256Hex(readTranscriptBytes(file2, { strictBlobs: true })), hash2);

  // Re-running plan shows 0 remaining plain candidates and 2 compressed files.
  const planAfter = planTranscriptMigration(transcriptsDir);
  assert.equal(planAfter.candidates.length, 0);
  assert.equal(planAfter.alreadyCompressedCount, 2);

  // Migrating an already-compressed file is a safe no-op skip.
  const skipped = migrateTranscriptFile(`${file1}.zst`);
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.reason, "already-compressed");
});

// ── Adversarial security & correctness regression tests (Blockers 1–5) ──

test("Blocker 1 regression: updateMacUpdaterCache on oversized ZIP never deletes active pending-update-tmp", (t) => {
  const userDataDir = scratchDir(t, "updater-oversized");
  const cacheDir = path.join(userDataDir, "update-cache");
  const tempDir = path.join(userDataDir, "pending-update-tmp");
  const pendingDir = path.join(userDataDir, "pending-update");
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(pendingDir, { recursive: true });

  const activeZipPath = path.join(tempDir, "Feynest-0.66.0-arm64.zip");
  const activePayload = Buffer.alloc(16_384, 0x5a);
  fs.writeFileSync(activeZipPath, activePayload);
  fs.writeFileSync(path.join(cacheDir, "update.zip"), "old-cached-zip");
  fs.writeFileSync(path.join(cacheDir, "current.blockmap"), "old-blockmap");
  fs.writeFileSync(path.join(pendingDir, "state.json"), '{"version":"0.65.9"}');

  const outcome = updateMacUpdaterCache({
    userDataDir,
    zipPath: activeZipPath,
    blockmapData: Buffer.from("new-blockmap"),
    maxCacheBytes: 4_096,
  });

  assert.equal(outcome.cached, false);
  assert.equal(outcome.clearedStaleCache, true);
  // Active download ZIP in pending-update-tmp MUST survive untouched!
  assert.equal(fs.existsSync(activeZipPath), true);
  assert.equal(fs.readFileSync(activeZipPath).equals(activePayload), true);
  // Pending update dir stays untouched!
  assert.equal(fs.readFileSync(path.join(pendingDir, "state.json"), "utf8"), '{"version":"0.65.9"}');
  // Stale update-cache artifacts WERE cleared cleanly.
  assert.equal(fs.existsSync(path.join(cacheDir, "update.zip")), false);
  assert.equal(fs.existsSync(path.join(cacheDir, "current.blockmap")), false);
});

test("Blocker 2 regression: compress=true with dedupe=false escapes sentinels, non-UTF-8 is unmangled, and migration aborts on TOCTOU", (t) => {
  const root = scratchDir(t, "b2-sentinel-toctou");
  const recordDir = path.join(root, "record");
  fs.mkdirSync(recordDir, { recursive: true });

  // 1. compress: true, dedupe: false with literal sentinel & escaped sentinel strings.
  const trickyText =
    JSON.stringify({
      schema_version: 2,
      kind: "prompt",
      text: `Literal ${BLOB_SENTINEL_PREFIX}esc:keep and ${BLOB_SENTINEL_PREFIX}sha256:${"b".repeat(64)}:b64__`,
      at: "2026-12-28T10:00:00.000Z",
    }) + "\n";
  const trickyHash = sha256Hex(Buffer.from(trickyText, "utf8"));

  const dayFile = path.join(recordDir, "2026-12-28.jsonl");
  writeTranscriptText(dayFile, trickyText, { compress: true, dedupe: false, recordDir });
  assert.equal(readTranscriptText(dayFile, { recordDir }), trickyText);
  assert.equal(sha256Hex(readTranscriptBytes(dayFile, { recordDir })), trickyHash);

  // readRecordFilesFromDir also restores escaped sentinels in .jsonl.zst day files!
  const exportedDays = readRecordFilesFromDir(recordDir, { from: "2026-12-28", to: "2026-12-28" });
  assert.equal(exportedDays.length, 1);
  assert.equal(exportedDays[0].text, trickyText);

  // Also test migrateTranscriptFile(..., { dedupe: false }) with literal sentinels.
  const plainFile = path.join(root, "tricky-migrate.jsonl");
  fs.writeFileSync(plainFile, trickyText, "utf8");
  const migrated = migrateTranscriptFile(plainFile, { dedupe: false });
  assert.equal(migrated.status, "migrated");
  assert.equal(migrated.verifiedSha256, trickyHash);
  assert.equal(readTranscriptText(plainFile), trickyText);

  // 2. Non-UTF-8 binary payload containing raw sentinel bytes is skipped by migration and never mangled on read.
  const binaryWithSentinel = Buffer.concat([
    Buffer.from([0xff, 0xfe, 0x80]),
    Buffer.from(`${BLOB_SENTINEL_PREFIX}esc:raw`),
    Buffer.from([0xc3, 0x28]),
  ]);
  const binPath = path.join(root, "binary.jsonl");
  fs.writeFileSync(binPath, binaryWithSentinel);
  const skippedBin = migrateTranscriptFile(binPath);
  assert.equal(skippedBin.status, "skipped");
  assert.equal(skippedBin.reason, "non-utf8-contains-sentinel");
  assert.equal(fs.readFileSync(binPath).equals(binaryWithSentinel), true);

  const binZstPath = path.join(root, "binary-direct.jsonl.zst");
  fs.writeFileSync(binZstPath, compressZstd(binaryWithSentinel));
  const readBin = readTranscriptBytesDetailed(binZstPath);
  assert.equal(readBin.bytes.equals(binaryWithSentinel), true, "non-UTF-8 bytes must not be mangled by U+FFFD replacement");

  // 3. TOCTOU guard: concurrent append during migrateTranscriptFile aborts cleanly with zero data loss.
  const liveFile = path.join(root, "concurrent.jsonl");
  fs.writeFileSync(liveFile, '{"turn":1}\n', "utf8");
  assert.throws(
    () =>
      migrateTranscriptFile(liveFile, {
        beforeCommit: () => {
          fs.appendFileSync(liveFile, '{"turn":2,"concurrent":true}\n', "utf8");
        },
      }),
    /changed during migration/,
  );
  assert.equal(fs.existsSync(`${liveFile}.zst`), false, "aborted migration must not leave .zst");
  assert.equal(
    fs.readdirSync(root).filter((n) => n.endsWith(".tmp")).length,
    0,
    "aborted migration must clean up temp file",
  );
  assert.equal(
    fs.readFileSync(liveFile, "utf8"),
    '{"turn":1}\n{"turn":2,"concurrent":true}\n',
    "original file with concurrent append must remain completely intact",
  );
});

test("Blocker 3 regression: BrowserPartitionStore.pruneCaches refuses symlinked cache dirs, partition dirs, and cache children", (t) => {
  const root = scratchDir(t, "b3-symlink");
  const userDataDir = path.join(root, "userdata");
  const partitionsRoot = partitionsRootFor(userDataDir);
  const victimDir = path.join(root, "victim-outside");
  fs.mkdirSync(partitionsRoot, { recursive: true });
  fs.mkdirSync(victimDir, { recursive: true });
  fs.writeFileSync(path.join(victimDir, "precious.txt"), "DO_NOT_DELETE_" + "v".repeat(10_000));

  // Case A: partition is real, but its `Cache` dir is a symlink to victimDir.
  const idSymCache = "identity-symlink-cache";
  const dirSymCache = path.join(partitionsRoot, partitionDirNameForIdentity(idSymCache));
  fs.mkdirSync(dirSymCache, { recursive: true });
  fs.symlinkSync(victimDir, path.join(dirSymCache, "Cache"), "dir");

  // Case B: partition dir itself is a symlink to an external directory with a `Cache` subdir.
  const outsidePart = path.join(root, "outside-partition");
  fs.mkdirSync(path.join(outsidePart, "Cache"), { recursive: true });
  fs.writeFileSync(path.join(outsidePart, "Cache", "data"), "x".repeat(10_000));
  const idSymPart = "identity-symlink-part";
  fs.symlinkSync(outsidePart, path.join(partitionsRoot, partitionDirNameForIdentity(idSymPart)), "dir");

  // Case C: real partition with real Cache containing a symlink child to victimDir.
  const idNested = "identity-nested-link";
  const dirNested = path.join(partitionsRoot, partitionDirNameForIdentity(idNested));
  fs.mkdirSync(path.join(dirNested, "Cache"), { recursive: true });
  fs.writeFileSync(path.join(dirNested, "Cache", "small.bin"), "s".repeat(100));
  fs.symlinkSync(victimDir, path.join(dirNested, "Cache", "evil-link"), "dir");

  const store = new BrowserPartitionStore({ userDataDir });
  store.register(idSymCache, { origin: "session" });
  store.register(idSymPart, { origin: "session" });
  store.register(idNested, { origin: "session" });

  // Budget of 500 bytes: Case C's real Cache is only 100 bytes (symlink child is skipped so it does NOT inflate size to 10KB!).
  const report = store.pruneCaches({ maxCacheBytesPerPartition: 500, maxTotalCacheBytes: 500 });
  assert.equal(report.prunedDirs.length, 0, "symlinked targets and uninflated real cache must not be pruned");
  assert.equal(fs.readFileSync(path.join(victimDir, "precious.txt"), "utf8").startsWith("DO_NOT_DELETE_"), true);
  assert.equal(fs.existsSync(path.join(outsidePart, "Cache", "data")), true);
  assert.equal(fs.lstatSync(path.join(dirSymCache, "Cache")).isSymbolicLink(), true);
});

test("Blocker 4 regression: transcript-codec and record-export block blob amplification bombs, maxOutputBytes <= 0, and symlinked blob prefix dirs", (t) => {
  const root = scratchDir(t, "b4-dos-symlink");
  const recordDir = path.join(root, "record");
  const blobsDir = path.join(recordDir, "transcripts", "blobs");
  const claudeDir = path.join(recordDir, "transcripts", "claude");
  fs.mkdirSync(claudeDir, { recursive: true });

  // 1. maxOutputBytes <= 0 throws TranscriptSizeLimitError (never ERR_OUT_OF_RANGE).
  const tinyZst = compressZstd(Buffer.from("hello\n"));
  assert.throws(() => decompressZstd(tinyZst, { maxOutputBytes: 0 }), TranscriptSizeLimitError);
  assert.throws(() => decompressZstd(tinyZst, { maxOutputBytes: -5 }), TranscriptSizeLimitError);

  // 2. Blob amplification bomb: one 16 KiB blob referenced 20× (~430 KiB expanded) inside a small .zst file.
  const imgBytes = makeSyntheticImage("png", "bomb-blob", 16 * 1024);
  const stored = storeBlobAtomic(blobsDir, imgBytes);
  const sentinel = `${BLOB_SENTINEL_PREFIX}sha256:${stored.sha256}:b64__`;
  const bombPayload = JSON.stringify({ imgs: Array.from({ length: 20 }, () => sentinel) }) + "\n";
  const bombPath = path.join(claudeDir, "bomb.jsonl.zst");
  fs.writeFileSync(bombPath, compressZstd(bombPayload));

  // Both transcript-codec and record-export enforce maxOutputBytes against blob amplification!
  assert.throws(
    () => readTranscriptText(bombPath, { recordDir, maxOutputBytes: 32 * 1024 }),
    TranscriptSizeLimitError,
  );
  assert.throws(
    () => readExportTranscript(recordDir, "transcripts/claude/bomb.jsonl", { maxOutputBytes: 32 * 1024 }),
    /exceeded/,
  );

  // Single oversized blob rejected BEFORE reading full blob content.
  const singleRef = JSON.stringify({ img: sentinel }) + "\n";
  const singlePath = path.join(claudeDir, "single.jsonl.zst");
  fs.writeFileSync(singlePath, compressZstd(singleRef));
  assert.throws(
    () => readTranscriptText(singlePath, { recordDir, maxOutputBytes: 1024 }),
    TranscriptSizeLimitError,
  );

  // 3. Symlinked blobs/sha256/<prefix> directory escaping blobsDir is REFUSED by both readers!
  const outsideSecretDir = path.join(root, "outside-secret");
  fs.mkdirSync(outsideSecretDir, { recursive: true });
  const secretBytes = Buffer.from("SECRET_OUTSIDE_FILE_PAYLOAD");
  const secretHash = sha256Hex(secretBytes);
  fs.writeFileSync(path.join(outsideSecretDir, secretHash), secretBytes);

  const shaRoot = path.join(blobsDir, "sha256");
  fs.mkdirSync(shaRoot, { recursive: true });
  const prefixLink = path.join(shaRoot, secretHash.slice(0, 2));
  if (!fs.existsSync(prefixLink)) {
    fs.symlinkSync(outsideSecretDir, prefixLink, "dir");
  }

  const escapeSentinel = `${BLOB_SENTINEL_PREFIX}sha256:${secretHash}:raw__`;
  const escapeTranscript = JSON.stringify({ leak: escapeSentinel }) + "\n";
  const escapePath = path.join(claudeDir, "escape.jsonl.zst");
  fs.writeFileSync(escapePath, compressZstd(escapeTranscript));

  const codecRes = readTranscriptTextDetailed(escapePath, { recordDir });
  assert.equal(codecRes.text.includes("SECRET_OUTSIDE_FILE_PAYLOAD"), false);
  assert.equal(codecRes.blobIssues.length, 1);
  assert.equal(codecRes.blobIssues[0].code, "unreadable");

  const exportRes = readExportTranscript(recordDir, "transcripts/claude/escape.jsonl")!;
  assert.equal(exportRes.text.includes("SECRET_OUTSIDE_FILE_PAYLOAD"), false);
  assert.equal(exportRes.blobIssues.length, 1);
  assert.equal(exportRes.blobIssues[0].code, "unreadable");

  // 4. Symlinked transcript & day file escaping recordDir are refused by record-export.
  const outsideTranscript = path.join(root, "outside.jsonl");
  fs.writeFileSync(outsideTranscript, '{"secret":"outside"}\n');
  fs.symlinkSync(outsideTranscript, path.join(claudeDir, "escaped-link.jsonl"));
  fs.symlinkSync(outsideTranscript, path.join(recordDir, "2026-12-29.jsonl"));
  assert.equal(resolveExportTranscriptPath(recordDir, "transcripts/claude/escaped-link.jsonl"), null);
  assert.deepEqual(readRecordFilesFromDir(recordDir, { from: "2026-12-29", to: "2026-12-29" }), []);
});

test("Blocker 5 regression: HistoryService.forget() streams past UI scan caps to remove old records and .zst transcripts completely", async (t) => {
  const root = scratchDir(t, "b5-forget-complete");
  const recordDir = path.join(root, "record");
  fs.mkdirSync(recordDir, { recursive: true });

  // Day 1 holds an old run (`run-old-day1`) with a session link and compressed transcript.
  const oldDay = "2026-12-01";
  const oldEntries = [
    {
      schema_version: 2,
      kind: "run_started",
      run_id: "run-old-day1",
      goal: "Old secret run CANARY",
      started_by: "user",
      event_id: "ev-old-start",
      at: `${oldDay}T10:00:00.000Z`,
      canvas: "wd",
      task_id: "run-old-day1",
      session_id: null,
      actor_identity: { kind: "user", ref: "user" },
      node_ref: null,
      input_refs: [],
      output_refs: [],
      evidence: [],
      intent: "decision",
      privacy_scope: "workspace",
      provenance: { method: "main", source_schema_version: 2 },
    },
    {
      schema_version: 2,
      kind: "session",
      node: "terminal:agent",
      provider: "claude",
      session_id: "old-sess-day1",
      event_id: "ev-old-sess",
      at: `${oldDay}T10:01:00.000Z`,
      canvas: "wd",
      task_id: "run-old-day1",
      session_id_dup: undefined,
      actor_identity: { kind: "system", ref: "system" },
      node_ref: "terminal:agent",
      input_refs: [],
      output_refs: [],
      evidence: [],
      intent: "observation",
      privacy_scope: "workspace",
      provenance: { method: "main", source_schema_version: 2 },
    },
    {
      schema_version: 2,
      kind: "run_ended",
      run_id: "run-old-day1",
      reason: "ended",
      by: "user",
      transcripts: [
        { node: "terminal:agent", provider: "claude", session_id: "old-sess-day1", path: "transcripts/claude/old-sess-day1.jsonl" },
      ],
      event_id: "ev-old-end",
      at: `${oldDay}T10:05:00.000Z`,
      canvas: "wd",
      task_id: "run-old-day1",
      session_id: null,
      actor_identity: { kind: "user", ref: "user" },
      node_ref: null,
      input_refs: [],
      output_refs: [],
      evidence: [],
      intent: "decision",
      privacy_scope: "workspace",
      provenance: { method: "main", source_schema_version: 2 },
    },
  ];
  fs.writeFileSync(path.join(recordDir, `${oldDay}.jsonl`), oldEntries.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");

  // Keep a compressed transcript for `old-sess-day1`.
  const oldNative = path.join(root, "old-native.jsonl");
  fs.writeFileSync(oldNative, '{"type":"user","timestamp":"2026-12-01T10:02:00.000Z","message":{"role":"user","content":"OLD CANARY"}}\n');
  await new TranscriptKeeper(recordDir, { compressedTranscripts: true }).keep([
    { provider: "claude", sessionId: "old-sess-day1", sessionFile: oldNative },
  ]);
  const oldZstPath = path.join(recordDir, "transcripts/claude/old-sess-day1.jsonl.zst");
  assert.equal(fs.existsSync(oldZstPath), true);

  // Days 2..15 hold large newer traffic so UI scan cap truncates well before day 1!
  for (let day = 2; day <= 15; day++) {
    const dayStr = `2026-12-${String(day).padStart(2, "0")}`;
    const lines = Array.from({ length: 40 }, (_, i) =>
      JSON.stringify({
        schema_version: 2,
        kind: "prompt",
        actor: "terminal:agent",
        session: null,
        text: `Newer traffic day ${day} item ${i} ` + "p".repeat(300),
        event_id: `ev-${day}-${i}`,
        at: `${dayStr}T10:${String(i).padStart(2, "0")}:00.000Z`,
        canvas: "wd",
        task_id: `run-new-${day}`,
        session_id: null,
        actor_identity: { kind: "user", ref: "user" },
        node_ref: "terminal:agent",
        input_refs: [],
        output_refs: [],
        evidence: [],
        intent: "decision",
        privacy_scope: "workspace",
        provenance: { method: "main", source_schema_version: 2 },
      }),
    );
    fs.writeFileSync(path.join(recordDir, `${dayStr}.jsonl`), lines.join("\n") + "\n", "utf8");
  }

  const policy = new HistoryPolicy(recordDir);
  const memory = new MemoryStore(path.join(root, "memory"), path.join(root, "no-native"), () => null);
  const curator = new MemoryCuratorController(memory, { actor: () => "you", episodeAvailable: (e) => policy.episodeAllowed(e) });
  const episodes = new EpisodeStore(path.join(root, "episodes"), (e) => policy.episodeAllowed(e));

  const service = new HistoryService({
    recordDir,
    episodes,
    tasks: () => [],
    curator: () => curator,
    memory,
    cancel: () => {},
    whenIdle: async () => {},
    maxRecordCacheBytes: 30 * 1024,
    maxRecordCacheEntries: 100,
    maxRecordScanBytes: 40 * 1024,
    maxRecordScanEntries: 100,
  });

  // UI list is capped and does NOT include day 1.
  const listed = service.list("wd");
  assert.equal(listed.truncated, true);
  assert.equal(listed.items.some((i) => i.id === "run:run-old-day1"), false);

  // Yet forget() streams past UI scan caps and scrubs day 1's records AND .zst transcript completely!
  const forgotten = await service.forget("wd", "run:run-old-day1");
  assert.deepEqual(forgotten, { ok: true });
  assert.equal(fs.readFileSync(path.join(recordDir, `${oldDay}.jsonl`), "utf8").trim(), "", "old day record entries scrubbed");
  assert.equal(fs.existsSync(oldZstPath), false, "old compressed session transcript removed");
  assert.equal(policy.sessionAllowed("claude", "old-sess-day1"), false);
  assert.ok(service.cacheStats().bytes <= 30 * 1024, "forget() does not bloat dayFileCache");
});
