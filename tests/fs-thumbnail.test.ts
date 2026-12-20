import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FsThumbnails, registerThumbnailIpc } from "../electron/fs-thumbnail";

async function setup(t: test.TestContext, limit = 2) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "feynest-thumbnails-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, "root"); await fs.mkdir(root);
  const file = path.join(root, "image.png"); await fs.writeFile(file, "image");
  const calls: { width: number; height: number }[] = [];
  let fail = false;
  let empty = false;
  let fallback = 0;
  const image = { isEmpty: () => empty, resize: () => image, toDataURL: () => "data:image/png;base64,AA==" };
  const service = new FsThumbnails(() => [root], {
    createThumbnailFromPath: async (_file, size) => { calls.push(size); if (fail) throw Error("unsupported"); return image; },
    createFromPath: () => { fallback++; return image; },
  }, limit);
  return { root, temp, file, calls, service, fail: () => { fail = true; }, empty: () => { empty = true; }, fallback: () => fallback };
}
test("validates paths, sizes, realpath scope and handles missing files without throwing", async t => {
  const s = await setup(t);
  for (const value of [undefined, 1, "relative", "/a\0b"]) assert.deepEqual(await s.service.thumbnail(value), { ok: false, error: "invalid" });
  for (const size of [NaN, Infinity, "200", null]) assert.deepEqual(await s.service.thumbnail(s.file, size), { ok: false, error: "invalid" });
  assert.equal((await s.service.thumbnail(path.join(s.root, "missing"))).ok, false);
  const outside = path.join(s.temp, "outside.png"); await fs.writeFile(outside, "outside");
  assert.deepEqual(await s.service.thumbnail(outside), { ok: false, error: "outside-folders" });
  const link = path.join(s.root, "escape.png"); await fs.symlink(outside, link);
  assert.deepEqual(await s.service.thumbnail(link), { ok: false, error: "outside-folders" });
  assert.equal(s.calls.length, 0);
});
test("caps dimensions, caches by modified time and size, evicts least recently used entries", async t => {
  const s = await setup(t);
  assert.equal((await s.service.thumbnail(s.file)).ok, true);
  await s.service.thumbnail(s.file); assert.equal(s.calls.length, 1);
  await s.service.thumbnail(s.file, 1); assert.equal(s.calls[1].width, 64);
  await s.service.thumbnail(s.file); // Touch default so 64 is evicted next.
  await s.service.thumbnail(s.file, 9999); assert.equal(s.calls[2].width, 512);
  await s.service.thumbnail(s.file); assert.equal(s.calls.length, 3);
  await s.service.thumbnail(s.file, 64); assert.equal(s.calls.length, 4);
  await fs.utimes(s.file, new Date(), new Date(Date.now() + 5000));
  await s.service.thumbnail(s.file, 64); assert.equal(s.calls.length, 5);
});
test("fallback is restricted to standard images; native failures and empty images are safe", async t => {
  const s = await setup(t); s.fail();
  assert.equal((await s.service.thumbnail(s.file)).ok, true); assert.equal(s.fallback(), 1);
  const pdf = path.join(s.root, "file.pdf"); await fs.writeFile(pdf, "pdf");
  assert.deepEqual(await s.service.thumbnail(pdf), { ok: false, error: "unavailable" }); assert.equal(s.fallback(), 1);
  s.empty(); assert.equal((await s.service.thumbnail(s.file, 100)).ok, false);
});
test("rejects directories and oversized source files before native image work", async t => {
  const s = await setup(t);
  assert.equal((await s.service.thumbnail(s.root)).ok, false);
  await fs.truncate(s.file, 101 * 1024 * 1024);
  assert.deepEqual(await s.service.thumbnail(s.file), { ok: false, error: "too-large-or-not-file" });
  assert.equal(s.calls.length, 0);
});

test("thumbnail IPC rejects untrusted windows before inspecting or rendering a path", async t => {
  const s = await setup(t);
  let handler!: (event: { window: string; frame: string }, filePath: unknown, size?: unknown) => Promise<import("../shared/fs-thumbnail").ThumbnailResult>;
  registerThumbnailIpc({ handle: (channel, callback) => { assert.equal(channel, "fs:thumbnail"); handler = callback; } }, event => event.window === "main" && event.frame === "main", s.service);
  for (const event of [{window: "guest", frame: "main"}, {window: "main", frame: "child"}]) assert.deepEqual(await handler(event, s.file), {ok: false, error: "invalid-sender"});
  assert.equal(s.calls.length, 0);
  assert.equal((await handler({window: "main", frame: "main"}, s.file)).ok, true);
  assert.equal(s.calls.length, 1);
});
