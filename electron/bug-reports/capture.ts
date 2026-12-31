/**
 * Main-process pixel capture and in-memory editing session manager (§2.5).
 *
 * Privacy invariants:
 *  - Original captures stay ONLY in main-process memory for the active editing
 *    session — NEVER written to disk and NEVER sent to React.
 *  - Refuses capture if `hasAnySecretLock()` is true before, during, or after
 *    `capturePage`, checking `getGlobalSecretLockEpoch()` before and after.
 *  - Locked covers (`locked: true`) captured initially cannot be lifted by
 *    subsequent `applyMarks` calls from the renderer.
 *  - On review (`finalizeForReview`), burns solid opaque marks into pixels,
 *    scales to <= 2,000px long edge, strips PNG to 5 allowed chunks, zeroes and
 *    drops the in-memory original.
 */

import crypto from "node:crypto";
import { BUG_REPORT_LIMITS, type CaptureRect } from "../../shared/bug-report";
import { clampMarkBox, type VisualMark } from "../../shared/mark";
import { renderRedactedPng, type PixelFormat } from "./raster";

export interface RawBitmapFrame {
  bitmap: Buffer;
  width: number;
  height: number;
  format: PixelFormat;
}

export interface CaptureManagerDeps {
  getWindowContentSize: () => [number, number] | null;
  capturePage: (rect: { x: number; y: number; width: number; height: number }) => Promise<RawBitmapFrame>;
  hasAnySecretLock: () => boolean;
  getGlobalSecretLockEpoch: () => number;
  encodeBgraToPng?: (bgra: Buffer, width: number, height: number) => Buffer;
}

export interface RenderedCapture {
  png: Buffer;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  previewDataUrl: string;
  marks: VisualMark[];
}

export class CaptureError extends Error {
  constructor(
    public readonly code: "capture_locked" | "unknown",
    message: string,
  ) {
    super(message);
    this.name = "CaptureError";
  }
}

interface RawCaptureSession {
  bitmap: Buffer;
  width: number;
  height: number;
  format: PixelFormat;
  lockedCovers: Extract<VisualMark, { kind: "cover" }>[];
  createdAt: number;
}

function sanitizeMarks(marks: readonly VisualMark[]): VisualMark[] {
  const out: VisualMark[] = [];
  for (const m of marks) {
    if (m.kind === "cover") {
      out.push({
        ...(m.id ? { id: m.id } : {}),
        kind: "cover",
        box: clampMarkBox(m.box),
        why: m.why,
        ...(m.locked ? { locked: true } : {}),
        ...(m.label ? { label: m.label.slice(0, 64) } : {}),
      });
    } else if (m.kind === "brush") {
      const pts = m.points
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) }));
      if (pts.length > 0) {
        out.push({
          ...(m.id ? { id: m.id } : {}),
          kind: "brush",
          points: pts,
          width: Math.max(0.005, Math.min(0.15, Number.isFinite(m.width) ? m.width : 0.03)),
        });
      }
    } else if (m.kind === "circle") {
      const pts = m.points
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: Math.max(0, Math.min(1, p.x)), y: Math.max(0, Math.min(1, p.y)) }));
      if (pts.length > 0) {
        out.push({
          ...(m.id ? { id: m.id } : {}),
          kind: "circle",
          points: pts,
        });
      }
    }
  }
  return out;
}

function mergeLockedCovers(
  requested: VisualMark[],
  lockedCovers: readonly Extract<VisualMark, { kind: "cover" }>[],
): VisualMark[] {
  if (lockedCovers.length === 0) return requested;
  // Re-attach every locked cover so renderer cannot lift a locked cover.
  const withoutMatchingLocked = requested.filter((m) => {
    if (m.kind !== "cover" || !m.locked) return true;
    return !lockedCovers.some(
      (lc) =>
        (lc.id && m.id === lc.id) ||
        (lc.box.x === m.box.x && lc.box.y === m.box.y && lc.box.w === m.box.w && lc.box.h === m.box.h),
    );
  });
  return [...withoutMatchingLocked, ...lockedCovers.map((c) => structuredClone(c))];
}

function buildRenderedCapture(
  session: RawCaptureSession,
  marks: VisualMark[],
  encodeBgraToPng?: (bgra: Buffer, width: number, height: number) => Buffer,
): RenderedCapture {
  const { png, width, height } = renderRedactedPng({
    bitmap: session.bitmap,
    width: session.width,
    height: session.height,
    format: session.format,
    marks,
    maxEdgePx: BUG_REPORT_LIMITS.imageMaxEdgePx,
    encodeBgraToPng,
  });
  if (png.byteLength > BUG_REPORT_LIMITS.imageMaxBytes) {
    throw new CaptureError("unknown", "Captured picture exceeds the 4 MiB size limit.");
  }
  const sha256 = crypto.createHash("sha256").update(png).digest("hex");
  const previewDataUrl = `data:image/png;base64,${png.toString("base64")}`;
  return {
    png,
    sha256,
    bytes: png.byteLength,
    width,
    height,
    previewDataUrl,
    marks,
  };
}

export class BugReportCaptureManager {
  private readonly sessions = new Map<string, RawCaptureSession>();

  constructor(private readonly deps: CaptureManagerDeps) {}

  hasSession(reportId: string): boolean {
    return this.sessions.has(reportId);
  }

  async capture(
    reportId: string,
    area: CaptureRect,
    covers: readonly VisualMark[],
  ): Promise<RenderedCapture> {
    if (this.deps.hasAnySecretLock()) {
      throw new CaptureError(
        "capture_locked",
        "Screenshot refused while a protected browser sign-in is in progress.",
      );
    }
    const epochBefore = this.deps.getGlobalSecretLockEpoch();

    const size = this.deps.getWindowContentSize();
    if (!size) {
      throw new CaptureError("unknown", "The Feynest window is not available to capture.");
    }
    const [cw, ch] = size;
    const nums = [area.x, area.y, area.width, area.height];
    if (!nums.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new CaptureError("unknown", "Invalid capture area.");
    }

    const x = Math.max(0, Math.min(Math.round(area.x), cw));
    const y = Math.max(0, Math.min(Math.round(area.y), ch));
    const width = Math.min(Math.round(area.width), cw - x);
    const height = Math.min(Math.round(area.height), ch - y);
    if (width < 4 || height < 4) {
      throw new CaptureError("unknown", "Selected area is too small to capture.");
    }

    const frame = await this.deps.capturePage({ x, y, width, height });

    const epochAfter = this.deps.getGlobalSecretLockEpoch();
    if (this.deps.hasAnySecretLock() || epochAfter !== epochBefore) {
      // Zero and discard immediately if a lock appeared during capture.
      frame.bitmap.fill(0);
      throw new CaptureError(
        "capture_locked",
        "Screenshot discarded because a protected browser sign-in started during capture.",
      );
    }

    if (frame.width < 1 || frame.height < 1 || frame.bitmap.length < frame.width * frame.height * 4) {
      frame.bitmap.fill(0);
      throw new CaptureError("unknown", "Captured image frame was empty.");
    }

    // Drop any previous raw session for this report cleanly.
    this.dropSession(reportId);

    const sanitized = sanitizeMarks(covers);
    const lockedCovers = sanitized.filter(
      (m): m is Extract<VisualMark, { kind: "cover" }> => m.kind === "cover" && m.locked === true,
    );

    const session: RawCaptureSession = {
      bitmap: frame.bitmap,
      width: frame.width,
      height: frame.height,
      format: frame.format,
      lockedCovers,
      createdAt: Date.now(),
    };
    this.sessions.set(reportId, session);

    try {
      return buildRenderedCapture(session, sanitized, this.deps.encodeBgraToPng);
    } catch (error) {
      this.dropSession(reportId);
      throw error;
    }
  }

  applyMarks(reportId: string, marks: readonly VisualMark[]): RenderedCapture {
    const session = this.sessions.get(reportId);
    if (!session) {
      throw new CaptureError("unknown", "No active capture editing session for this report.");
    }
    const sanitized = mergeLockedCovers(sanitizeMarks(marks), session.lockedCovers);
    return buildRenderedCapture(session, sanitized, this.deps.encodeBgraToPng);
  }

  /**
   * Produces the final immutable solid-covered PNG for review, then zeroes and
   * drops the in-memory original capture.
   */
  finalizeForReview(reportId: string, marks: readonly VisualMark[]): RenderedCapture | null {
    const session = this.sessions.get(reportId);
    if (!session) return null;
    try {
      const sanitized = mergeLockedCovers(sanitizeMarks(marks), session.lockedCovers);
      return buildRenderedCapture(session, sanitized, this.deps.encodeBgraToPng);
    } finally {
      this.dropSession(reportId);
    }
  }

  dropSession(reportId: string): void {
    const session = this.sessions.get(reportId);
    if (!session) return;
    session.bitmap.fill(0);
    this.sessions.delete(reportId);
  }

  clearAll(): void {
    for (const id of [...this.sessions.keys()]) {
      this.dropSession(id);
    }
  }
}
