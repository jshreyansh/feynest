import fs from "node:fs";
import path from "node:path";

const MIME_BY_EXT: Record<string, string> = {
  // Video
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  // Audio
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".flac": "audio/flac",
  ".opus": "audio/opus",
  // Images
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  // Documents & text
  ".pdf": "application/pdf",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".mdx": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jsonl": "application/x-ndjson; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
};

export function mimeTypeForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export type ParsedRange =
  | { ok: true; start: number; end: number }
  | { ok: false };

/**
 * Parses a single HTTP `Range: bytes=...` header against `totalSize`.
 * Supports open-ended (`bytes=0-`), bounded (`bytes=100-200`), and suffix (`bytes=-500`) ranges.
 */
export function parseByteRange(rangeHeader: string, totalSize: number): ParsedRange {
  if (totalSize <= 0) return { ok: false };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return { ok: false };
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return { ok: false };

  let start: number;
  let end: number;

  if (!rawStart) {
    // Suffix byte range: last N bytes
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return { ok: false };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize) {
      return { ok: false };
    }
    if (end >= totalSize) end = totalSize - 1;
    if (end < start) return { ok: false };
  }

  return { ok: true, start, end };
}

function createFileStream(filePath: string, start: number, end: number, signal?: AbortSignal): ReadableStream<Uint8Array> {
  let nodeStream: fs.ReadStream | null = null;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    if (nodeStream) {
      nodeStream.removeAllListeners();
      nodeStream.on("error", () => {});
      nodeStream.destroy();
      nodeStream = null;
    }
  };

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal?.aborted) {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
        return;
      }

      const stream = fs.createReadStream(filePath, {
        start,
        end,
        highWaterMark: 256 * 1024,
      });
      nodeStream = stream;

      const onAbort = () => {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      stream.on("data", (chunk: string | Buffer) => {
        if (closed) return;
        const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        try {
          controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          if (controller.desiredSize !== null && controller.desiredSize <= 0) {
            stream.pause();
          }
        } catch {
          cleanup();
        }
      });

      stream.on("end", () => {
        signal?.removeEventListener("abort", onAbort);
        if (closed) return;
        closed = true;
        nodeStream = null;
        try {
          controller.close();
        } catch {
          // already closed
        }
      });

      stream.on("error", (err) => {
        signal?.removeEventListener("abort", onAbort);
        if (closed) return;
        closed = true;
        nodeStream = null;
        try {
          controller.error(err);
        } catch {
          // already closed
        }
      });
    },
    pull() {
      if (nodeStream && !closed) {
        nodeStream.resume();
      }
    },
    cancel() {
      cleanup();
    },
  });
}

/**
 * Serves a local file with full HTTP Byte-Range (`206 Partial Content` + `Accept-Ranges: bytes`)
 * support so HTML5 `<video>` and `<audio>` elements in Electron custom protocol handlers can
 * scrub/seek smoothly without stalling or snapping back.
 */
export async function serveLocalFile(filePath: string, request: Request): Promise<Response> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return new Response("not found", { status: 404 });
  }
  if (!stat.isFile()) {
    return new Response("not found", { status: 404 });
  }

  const size = stat.size;
  const contentType = mimeTypeForPath(filePath);
  const rangeHeader = request.headers.get("range");
  const isHead = request.method.toUpperCase() === "HEAD";

  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, size);
    if (!parsed.ok) {
      return new Response(null, {
        status: 416,
        headers: {
          "Content-Range": `bytes */${size}`,
          "Accept-Ranges": "bytes",
        },
      });
    }

    const { start, end } = parsed;
    const chunkLength = end - start + 1;
    const headers = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(chunkLength),
      "Cache-Control": "no-store",
    };

    if (isHead) {
      return new Response(null, { status: 206, headers });
    }
    return new Response(createFileStream(filePath, start, end, request.signal), {
      status: 206,
      headers,
    });
  }

  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Content-Length": String(size),
    "Cache-Control": "no-store",
  };

  if (isHead || size === 0) {
    return new Response(null, { status: 200, headers });
  }

  return new Response(createFileStream(filePath, 0, size - 1, request.signal), {
    status: 200,
    headers,
  });
}
