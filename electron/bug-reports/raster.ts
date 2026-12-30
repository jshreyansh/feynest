/**
 * Pure pixel redaction, scaling, PNG encoding/decoding, and 5-chunk PNG metadata
 * stripping for Feynest Bug Reports (§2.5, §2.8).
 *
 * Security invariants:
 *  - `cover` and `brush` marks paint SOLID OPAQUE pixels (never blur or pixelate).
 *  - Scaling happens BEFORE painting marks so covered pixels never bleed across
 *    resampling boundaries into adjacent uncovered pixels.
 *  - Output PNGs are rewritten to keep ONLY `IHDR`, `PLTE`, `tRNS`, `IDAT`, `IEND`,
 *    validating CRC-32 and stripping all metadata (`tEXt`, `iTXt`, `zTXt`, `eXIf`,
 *    `pHYs`, `tIME`, etc.).
 */

import zlib from "node:zlib";
import { BUG_REPORT_LIMITS } from "../../shared/bug-report";
import { clampMarkBox, type VisualMark } from "../../shared/mark";

export type PixelFormat = "rgba" | "bgra";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Solid opaque dark slate used for `cover` and `brush` redactions. */
export const SOLID_COVER_COLOR: Readonly<RgbaColor> = Object.freeze({
  r: 30,
  g: 32,
  b: 37,
  a: 255,
});

/** Solid opaque red used for `circle` callout annotations. */
export const SOLID_CIRCLE_COLOR: Readonly<RgbaColor> = Object.freeze({
  r: 229,
  g: 72,
  b: 77,
  a: 255,
});

export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const ALLOWED_PNG_CHUNKS: ReadonlySet<string> = new Set([
  "IHDR",
  "PLTE",
  "tRNS",
  "IDAT",
  "IEND",
]);

// ── IEEE CRC-32 ──────────────────────────────────────────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Uint8Array, seed = 0): number {
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBytes.copy(out, 4);
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

// ── PNG 5-Chunk Stripper & Inspector ─────────────────────────────────────────

export interface PngChunkInfo {
  type: string;
  length: number;
}

export function inspectPngChunks(png: Uint8Array): PngChunkInfo[] {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  const chunks: PngChunkInfo[] = [];
  let offset = 8;
  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      throw new Error("Truncated PNG chunk header");
    }
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataEnd = offset + 8 + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk payload for ${type}`);
    }
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      throw new Error(`CRC-32 mismatch in PNG chunk ${type}`);
    }
    chunks.push({ type, length });
    offset = dataEnd + 4;
    if (type === "IEND") {
      if (offset !== buf.length) {
        throw new Error("Trailing data after PNG IEND chunk");
      }
      break;
    }
  }
  return chunks;
}

/**
 * Rewrites a PNG buffer to keep ONLY `IHDR`, `PLTE`, `tRNS`, `IDAT`, and `IEND`,
 * validating signature, chunk structure, CRC-32, dimensions, and no trailing bytes.
 */
export function stripPngChunks(png: Uint8Array): Buffer {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }

  const kept: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  let seenIhdr = false;
  let seenIdat = false;
  let seenIend = false;

  while (offset < buf.length) {
    if (offset + 12 > buf.length) {
      throw new Error("Truncated PNG chunk header");
    }
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    if (!/^[A-Za-z]{4}$/.test(type)) {
      throw new Error("Invalid PNG chunk type");
    }
    const dataEnd = offset + 8 + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk payload for ${type}`);
    }
    const storedCrc = buf.readUInt32BE(dataEnd);
    const computedCrc = crc32(buf.subarray(offset + 4, dataEnd));
    if (storedCrc !== computedCrc) {
      throw new Error(`Invalid CRC-32 in PNG chunk ${type}`);
    }

    if (!seenIhdr) {
      if (type !== "IHDR" || length !== 13) {
        throw new Error("PNG must start with a 13-byte IHDR chunk");
      }
      const width = buf.readUInt32BE(offset + 8);
      const height = buf.readUInt32BE(offset + 12);
      if (width === 0 || height === 0) {
        throw new Error("PNG dimensions must be positive");
      }
      seenIhdr = true;
    } else if (type === "IHDR") {
      throw new Error("Duplicate IHDR chunk");
    }

    if (type === "IDAT") seenIdat = true;
    if (type === "IEND") {
      if (length !== 0) throw new Error("IEND chunk must have zero length");
      seenIend = true;
    }

    if (ALLOWED_PNG_CHUNKS.has(type)) {
      kept.push(Buffer.from(buf.subarray(offset, dataEnd + 4)));
    }

    offset = dataEnd + 4;
    if (seenIend) {
      if (offset !== buf.length) {
        throw new Error("Trailing bytes after IEND chunk");
      }
      break;
    }
  }

  if (!seenIhdr || !seenIdat || !seenIend) {
    throw new Error("Incomplete PNG stream");
  }
  return Buffer.concat(kept);
}

export function readPngDimensions(png: Uint8Array): { width: number; height: number } {
  const buf = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature");
  }
  const type = buf.subarray(12, 16).toString("ascii");
  if (type !== "IHDR") throw new Error("Missing IHDR chunk");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

// ── Bitmap Conversion, Scaling, and Solid Opaque Mark Painting ───────────────

export function bgraToRgba(bgra: Uint8Array): Uint8Array {
  const out = new Uint8Array(bgra.length);
  for (let i = 0; i < bgra.length; i += 4) {
    out[i] = bgra[i + 2];
    out[i + 1] = bgra[i + 1];
    out[i + 2] = bgra[i];
    out[i + 3] = bgra[i + 3];
  }
  return out;
}

export function rgbaToBgra(rgba: Uint8Array): Uint8Array {
  return bgraToRgba(rgba);
}

/** Downscales a 4-byte-per-pixel bitmap so its long edge is at most `maxEdge` px. */
export function scaleBitmapToMaxEdge(
  src: Uint8Array,
  width: number,
  height: number,
  maxEdge: number = BUG_REPORT_LIMITS.imageMaxEdgePx,
): { data: Uint8Array; width: number; height: number } {
  if (width <= 0 || height <= 0) {
    throw new Error("Bitmap dimensions must be positive");
  }
  if (src.length < width * height * 4) {
    throw new Error("Bitmap buffer too small for declared dimensions");
  }
  const longEdge = Math.max(width, height);
  if (longEdge <= maxEdge) {
    return { data: new Uint8Array(src.subarray(0, width * height * 4)), width, height };
  }

  const scale = maxEdge / longEdge;
  const dstW = Math.max(1, Math.round(width * scale));
  const dstH = Math.max(1, Math.round(height * scale));
  const dst = new Uint8Array(dstW * dstH * 4);

  const xRatio = width / dstW;
  const yRatio = height / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor(dy * yRatio);
    const sy1 = Math.min(height, Math.max(sy0 + 1, Math.ceil((dy + 1) * yRatio)));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor(dx * xRatio);
      const sx1 = Math.min(width, Math.max(sx0 + 1, Math.ceil((dx + 1) * xRatio)));
      let c0 = 0;
      let c1 = 0;
      let c2 = 0;
      let c3 = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        let idx = (sy * width + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          c0 += src[idx];
          c1 += src[idx + 1];
          c2 += src[idx + 2];
          c3 += src[idx + 3];
          idx += 4;
          count++;
        }
      }
      const dIdx = (dy * dstW + dx) * 4;
      dst[dIdx] = Math.round(c0 / count);
      dst[dIdx + 1] = Math.round(c1 / count);
      dst[dIdx + 2] = Math.round(c2 / count);
      dst[dIdx + 3] = Math.round(c3 / count);
    }
  }
  return { data: dst, width: dstW, height: dstH };
}

function setPixel(
  data: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: Readonly<RgbaColor>,
  format: PixelFormat,
): void {
  if (x < 0 || x >= width || y < 0 || y >= height) return;
  const idx = (y * width + x) * 4;
  if (format === "bgra") {
    data[idx] = color.b;
    data[idx + 1] = color.g;
    data[idx + 2] = color.r;
    data[idx + 3] = color.a;
  } else {
    data[idx] = color.r;
    data[idx + 1] = color.g;
    data[idx + 2] = color.b;
    data[idx + 3] = color.a;
  }
}

function fillSolidRect(
  data: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: Readonly<RgbaColor>,
  format: PixelFormat,
): void {
  const minX = Math.max(0, Math.min(width, Math.floor(x0)));
  const minY = Math.max(0, Math.min(height, Math.floor(y0)));
  const maxX = Math.max(minX, Math.min(width, Math.ceil(x1)));
  const maxY = Math.max(minY, Math.min(height, Math.ceil(y1)));
  const b0 = format === "bgra" ? color.b : color.r;
  const b1 = color.g;
  const b2 = format === "bgra" ? color.r : color.b;
  const b3 = color.a;

  for (let y = minY; y < maxY; y++) {
    let idx = (y * width + minX) * 4;
    for (let x = minX; x < maxX; x++) {
      data[idx] = b0;
      data[idx + 1] = b1;
      data[idx + 2] = b2;
      data[idx + 3] = b3;
      idx += 4;
    }
  }
}

function fillSolidDisk(
  data: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  color: Readonly<RgbaColor>,
  format: PixelFormat,
): void {
  const r = Math.max(1, radius);
  const r2 = r * r;
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));
  for (let y = minY; y <= maxY; y++) {
    const dy = y - cy;
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        setPixel(data, width, height, x, y, color, format);
      }
    }
  }
}

function strokeSolidPolyline(
  data: Uint8Array,
  width: number,
  height: number,
  points: ReadonlyArray<{ x: number; y: number }>,
  radiusPx: number,
  color: Readonly<RgbaColor>,
  format: PixelFormat,
): void {
  if (points.length === 0) return;
  const clamped = points.map((p) => ({
    x: Math.max(0, Math.min(1, Number.isFinite(p.x) ? p.x : 0)) * (width - 1),
    y: Math.max(0, Math.min(1, Number.isFinite(p.y) ? p.y : 0)) * (height - 1),
  }));
  if (clamped.length === 1) {
    fillSolidDisk(data, width, height, clamped[0].x, clamped[0].y, radiusPx, color, format);
    return;
  }
  for (let i = 0; i < clamped.length - 1; i++) {
    const a = clamped[i];
    const b = clamped[i + 1];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, radiusPx * 0.4)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      fillSolidDisk(
        data,
        width,
        height,
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t,
        radiusPx,
        color,
        format,
      );
    }
  }
}

/**
 * Paints visual marks directly into a raw 4-byte-per-pixel bitmap (mutates a copy).
 * - `cover` & `brush`: solid opaque fill (zero original pixels remain).
 * - `circle`: solid opaque red stroke.
 * - `locked` covers are re-painted last so nothing can reveal or obscure them.
 */
export function paintMarksOnBitmap(
  src: Uint8Array,
  width: number,
  height: number,
  marks: readonly VisualMark[],
  format: PixelFormat = "rgba",
): Uint8Array {
  const out = new Uint8Array(src);
  const shortEdge = Math.min(width, height);

  // 1. Unlocked cover rects
  for (const mark of marks) {
    if (mark.kind === "cover" && !mark.locked) {
      const b = clampMarkBox(mark.box);
      fillSolidRect(
        out,
        width,
        height,
        b.x * width,
        b.y * height,
        (b.x + b.w) * width,
        (b.y + b.h) * height,
        SOLID_COVER_COLOR,
        format,
      );
    }
  }

  // 2. Solid opaque brush strokes
  for (const mark of marks) {
    if (mark.kind === "brush") {
      const normW = Math.max(0.005, Math.min(0.15, Number.isFinite(mark.width) ? mark.width : 0.03));
      const radiusPx = Math.max(2, (normW * shortEdge) / 2);
      strokeSolidPolyline(out, width, height, mark.points, radiusPx, SOLID_COVER_COLOR, format);
    }
  }

  // 3. Solid red circle annotations
  const circleRadius = Math.max(2, Math.round(shortEdge * 0.0045));
  for (const mark of marks) {
    if (mark.kind === "circle") {
      strokeSolidPolyline(out, width, height, mark.points, circleRadius, SOLID_CIRCLE_COLOR, format);
    }
  }

  // 4. Locked covers last (guaranteed 100% single solid opaque color).
  for (const mark of marks) {
    if (mark.kind === "cover" && mark.locked) {
      const b = clampMarkBox(mark.box);
      fillSolidRect(
        out,
        width,
        height,
        b.x * width,
        b.y * height,
        (b.x + b.w) * width,
        (b.y + b.h) * height,
        SOLID_COVER_COLOR,
        format,
      );
    }
  }

  return out;
}

// ── Pure PNG Encoder & Decoder (8-bit RGBA, 5-chunk clean) ───────────────────

export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Buffer {
  if (width <= 0 || height <= 0) throw new Error("PNG dimensions must be positive");
  if (rgba.length < width * height * 4) throw new Error("RGBA buffer too small");

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const dstOff = y * (1 + stride);
    raw[dstOff] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), dstOff + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodes a non-interlaced 8-bit RGB or RGBA PNG into raw RGBA pixels. */
export function decodePngToRgba(png: Uint8Array): { width: number; height: number; rgba: Uint8Array } {
  const clean = stripPngChunks(png);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];

  let offset = 8;
  while (offset < clean.length) {
    const length = clean.readUInt32BE(offset);
    const type = clean.subarray(offset + 4, offset + 8).toString("ascii");
    const data = clean.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("Interlaced PNGs are not supported");
    } else if (type === "IDAT") {
      idatParts.push(Buffer.from(data));
    }
    offset += 12 + length;
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  if (inflated.length < height * (1 + stride)) {
    throw new Error("Decompressed PNG data too short");
  }

  const recon = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (1 + stride)];
    const srcRow = y * (1 + stride) + 1;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const rawByte = inflated[srcRow + x];
      const a = x >= bpp ? recon[dstRow + x - bpp] : 0;
      const b = y > 0 ? recon[prevRow + x] : 0;
      const c = x >= bpp && y > 0 ? recon[prevRow + x - bpp] : 0;
      let val: number;
      if (filter === 0) val = rawByte;
      else if (filter === 1) val = (rawByte + a) & 0xff;
      else if (filter === 2) val = (rawByte + b) & 0xff;
      else if (filter === 3) val = (rawByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (rawByte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
      recon[dstRow + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, rgba: recon };
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < recon.length; i += 3, j += 4) {
    rgba[j] = recon[i];
    rgba[j + 1] = recon[i + 1];
    rgba[j + 2] = recon[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

/**
 * Full raster pipeline: scale to max 2,000px long edge, paint solid opaque
 * marks directly into pixels, encode PNG, and strip to the 5 allowed chunks.
 */
export function renderRedactedPng(input: {
  bitmap: Uint8Array;
  width: number;
  height: number;
  format: PixelFormat;
  marks: readonly VisualMark[];
  maxEdgePx?: number;
  encodeBgraToPng?: (bgra: Buffer, width: number, height: number) => Buffer;
}): { png: Buffer; width: number; height: number } {
  const scaled = scaleBitmapToMaxEdge(
    input.bitmap,
    input.width,
    input.height,
    input.maxEdgePx ?? BUG_REPORT_LIMITS.imageMaxEdgePx,
  );
  const painted = paintMarksOnBitmap(
    scaled.data,
    scaled.width,
    scaled.height,
    input.marks,
    input.format,
  );

  let rawPng: Buffer;
  if (input.encodeBgraToPng) {
    const bgra = input.format === "bgra" ? Buffer.from(painted) : Buffer.from(rgbaToBgra(painted));
    rawPng = input.encodeBgraToPng(bgra, scaled.width, scaled.height);
  } else {
    const rgba = input.format === "rgba" ? painted : bgraToRgba(painted);
    rawPng = encodeRgbaToPng(rgba, scaled.width, scaled.height);
  }

  const png = stripPngChunks(rawPng);
  return { png, width: scaled.width, height: scaled.height };
}
