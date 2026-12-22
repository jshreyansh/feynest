import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mimeTypeForPath, parseByteRange, serveLocalFile } from "../electron/local-media-response";

describe("local-media-response (Range-capable Electron media protocol)", () => {
  it("parses open, bounded, suffix, and invalid byte ranges", () => {
    assert.deepEqual(parseByteRange("bytes=0-", 1000), { ok: true, start: 0, end: 999 });
    assert.deepEqual(parseByteRange("bytes=100-199", 1000), { ok: true, start: 100, end: 199 });
    assert.deepEqual(parseByteRange("bytes=500-99999", 1000), { ok: true, start: 500, end: 999 });
    assert.deepEqual(parseByteRange("bytes=-250", 1000), { ok: true, start: 750, end: 999 });
    assert.deepEqual(parseByteRange("bytes=1000-", 1000), { ok: false });
    assert.deepEqual(parseByteRange("bytes=500-100", 1000), { ok: false });
    assert.deepEqual(parseByteRange("bytes=0-10", 0), { ok: false });
    assert.deepEqual(parseByteRange("items=0-10", 1000), { ok: false });
  });

  it("maps video/audio/image extensions to expected MIME types", () => {
    assert.equal(mimeTypeForPath("/tmp/demo.mp4"), "video/mp4");
    assert.equal(mimeTypeForPath("/tmp/screen.MOV"), "video/quicktime");
    assert.equal(mimeTypeForPath("/tmp/clip.webm"), "video/webm");
    assert.equal(mimeTypeForPath("/tmp/pic.png"), "image/png");
    assert.equal(mimeTypeForPath("/tmp/unknown.bin"), "application/octet-stream");
  });

  it("serves 200 OK, 206 Partial Content, HEAD, 416, and 404 accurately", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-media-"));
    const videoFile = path.join(dir, "sample.mp4");
    const payload = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    fs.writeFileSync(videoFile, payload);

    try {
      // Full GET
      const fullRes = await serveLocalFile(videoFile, new Request("tc-attachment://chat/abc"));
      assert.equal(fullRes.status, 200);
      assert.equal(fullRes.headers.get("accept-ranges"), "bytes");
      assert.equal(fullRes.headers.get("content-type"), "video/mp4");
      assert.equal(fullRes.headers.get("content-length"), String(payload.length));
      assert.equal(await fullRes.text(), payload.toString());

      // Bounded Range GET (scrubbing)
      const rangeRes = await serveLocalFile(
        videoFile,
        new Request("tc-attachment://chat/abc", { headers: { Range: "bytes=10-19" } }),
      );
      assert.equal(rangeRes.status, 206);
      assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
      assert.equal(rangeRes.headers.get("content-range"), `bytes 10-19/${payload.length}`);
      assert.equal(rangeRes.headers.get("content-length"), "10");
      assert.equal(await rangeRes.text(), "ABCDEFGHIJ");

      // Open-ended Range GET (initial <video> probe)
      const openRes = await serveLocalFile(
        videoFile,
        new Request("tc-attachment://chat/abc", { headers: { Range: "bytes=26-" } }),
      );
      assert.equal(openRes.status, 206);
      assert.equal(openRes.headers.get("content-range"), `bytes 26-35/${payload.length}`);
      assert.equal(await openRes.text(), "QRSTUVWXYZ");

      // HEAD request with Range
      const headRes = await serveLocalFile(
        videoFile,
        new Request("tc-attachment://chat/abc", { method: "HEAD", headers: { Range: "bytes=0-9" } }),
      );
      assert.equal(headRes.status, 206);
      assert.equal(headRes.headers.get("content-length"), "10");
      assert.equal(await headRes.text(), "");

      // Out-of-range -> 416
      const badRangeRes = await serveLocalFile(
        videoFile,
        new Request("tc-attachment://chat/abc", { headers: { Range: "bytes=999-" } }),
      );
      assert.equal(badRangeRes.status, 416);
      assert.equal(badRangeRes.headers.get("content-range"), `bytes */${payload.length}`);

      // Missing file -> 404
      const missingRes = await serveLocalFile(path.join(dir, "nope.mp4"), new Request("tc-attachment://chat/nope"));
      assert.equal(missingRes.status, 404);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
