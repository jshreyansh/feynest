/**
 * Least-privilege Electron IPC registration for Feynest Bug Reports (§2.4).
 *
 * Security invariants:
 *  - Every handler verifies `isAppSender(event)` (rejecting guest webviews & subframes).
 *  - Every argument is strictly validated against allowlisted shapes and limits.
 *  - No handler accepts an arbitrary file path, URL, repository, or label.
 */

import type { IpcMain, IpcMainInvokeEvent } from "electron";
import crypto from "node:crypto";
import {
  BUG_AREAS,
  type BugArea,
  type BugCredit,
  type BugReportEdit,
  type BugReportResult,
  type CaptureRect,
} from "../../shared/bug-report";
import type { CoverReason, VisualMark } from "../../shared/mark";
import type { BugReportService } from "./service";

const REPORT_ID_RE = /^br_[A-Za-z0-9_-]{4,80}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const COVER_REASONS: ReadonlySet<string> = new Set<CoverReason>([
  "typed",
  "content",
  "page",
  "locked",
  "you",
]);
const MAX_MARKS = 200;
const MAX_POINTS_PER_MARK = 2000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isReportId(v: unknown): v is string {
  return typeof v === "string" && REPORT_ID_RE.test(v);
}

function isRev(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 1;
}

function isApprovalHash(v: unknown): v is string {
  return typeof v === "string" && SHA256_HEX_RE.test(v);
}

function isArea(v: unknown): v is BugArea {
  return typeof v === "string" && (BUG_AREAS as readonly string[]).includes(v);
}

function parseOpenInput(raw: unknown): { area?: BugArea; failure?: string } | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) throw new Error("Invalid open request");
  const out: { area?: BugArea; failure?: string } = {};
  if (raw.area !== undefined) {
    if (!isArea(raw.area)) throw new Error("Invalid bug area");
    out.area = raw.area;
  }
  if (raw.failure !== undefined) {
    if (typeof raw.failure !== "string" || raw.failure.length > 4000) {
      throw new Error("Invalid failure text");
    }
    out.failure = raw.failure;
  }
  return out;
}

function parseCredit(raw: unknown): BugCredit {
  if (!isRecord(raw)) throw new Error("Invalid credit");
  if (raw.mode === "none") return { mode: "none" };
  if (raw.mode === "self" || raw.mode === "verified") {
    if (typeof raw.handle !== "string" || raw.handle.length > 64) {
      throw new Error("Invalid credit handle");
    }
    return { mode: raw.mode, handle: raw.handle };
  }
  throw new Error("Invalid credit mode");
}

function parseEditPatch(raw: unknown): BugReportEdit {
  if (!isRecord(raw)) throw new Error("Invalid edit patch");
  const allowedKeys = new Set(["title", "body", "area", "includeDiagnostics", "credit"]);
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) throw new Error(`Unsupported edit field: ${key}`);
  }
  const patch: BugReportEdit = {};
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string" || raw.title.length > 1000) throw new Error("Invalid title");
    patch.title = raw.title;
  }
  if (raw.body !== undefined) {
    if (typeof raw.body !== "string" || raw.body.length > 16000) throw new Error("Invalid body");
    patch.body = raw.body;
  }
  if (raw.area !== undefined) {
    if (!isArea(raw.area)) throw new Error("Invalid area");
    patch.area = raw.area;
  }
  if (raw.includeDiagnostics !== undefined) {
    if (typeof raw.includeDiagnostics !== "boolean") throw new Error("Invalid diagnostics flag");
    patch.includeDiagnostics = raw.includeDiagnostics;
  }
  if (raw.credit !== undefined) {
    patch.credit = parseCredit(raw.credit);
  }
  return patch;
}

function parseCaptureRect(raw: unknown): CaptureRect {
  if (!isRecord(raw)) throw new Error("Invalid capture area");
  const { x, y, width, height } = raw;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    throw new Error("Capture area coordinates must be finite numbers");
  }
  return { x, y, width, height };
}

function parsePoints(raw: unknown): Array<{ x: number; y: number }> {
  if (!Array.isArray(raw) || raw.length > MAX_POINTS_PER_MARK) {
    throw new Error("Invalid mark points");
  }
  const pts: Array<{ x: number; y: number }> = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.x !== "number" ||
      typeof item.y !== "number" ||
      !Number.isFinite(item.x) ||
      !Number.isFinite(item.y)
    ) {
      throw new Error("Invalid point coordinates");
    }
    pts.push({ x: item.x, y: item.y });
  }
  return pts;
}

function parseMarks(raw: unknown): VisualMark[] {
  if (!Array.isArray(raw) || raw.length > MAX_MARKS) {
    throw new Error("Invalid marks list");
  }
  const marks: VisualMark[] = [];
  for (const item of raw) {
    if (!isRecord(item)) throw new Error("Invalid mark");
    const id = item.id !== undefined ? (typeof item.id === "string" && item.id.length <= 64 ? item.id : undefined) : undefined;
    if (item.kind === "cover") {
      if (!isRecord(item.box)) throw new Error("Invalid cover box");
      const { x, y, w, h } = item.box;
      if (
        typeof x !== "number" ||
        typeof y !== "number" ||
        typeof w !== "number" ||
        typeof h !== "number" ||
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(w) ||
        !Number.isFinite(h)
      ) {
        throw new Error("Invalid cover box coordinates");
      }
      if (typeof item.why !== "string" || !COVER_REASONS.has(item.why)) {
        throw new Error("Invalid cover reason");
      }
      const label =
        item.label !== undefined
          ? typeof item.label === "string" && item.label.length <= 64
            ? item.label
            : undefined
          : undefined;
      marks.push({
        ...(id ? { id } : {}),
        kind: "cover",
        box: { x, y, w, h },
        why: item.why as CoverReason,
        ...(item.locked === true ? { locked: true } : {}),
        ...(label ? { label } : {}),
      });
    } else if (item.kind === "brush") {
      if (typeof item.width !== "number" || !Number.isFinite(item.width) || item.width <= 0 || item.width > 0.5) {
        throw new Error("Invalid brush width");
      }
      marks.push({
        ...(id ? { id } : {}),
        kind: "brush",
        points: parsePoints(item.points),
        width: item.width,
      });
    } else if (item.kind === "circle") {
      marks.push({
        ...(id ? { id } : {}),
        kind: "circle",
        points: parsePoints(item.points),
      });
    } else {
      throw new Error("Unsupported mark kind");
    }
  }
  return marks;
}

export function registerBugReportIpc(options: {
  ipcMain: Pick<IpcMain, "handle">;
  service: () => BugReportService | null;
  isAppSender: (event: IpcMainInvokeEvent) => boolean;
}): void {
  const { ipcMain, service, isAppSender } = options;

  const handle = (
    channel: string,
    run: (svc: BugReportService, args: unknown[]) => Promise<BugReportResult<unknown>>,
  ) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]): Promise<BugReportResult<unknown>> => {
      if (!isAppSender(event)) {
        throw new Error("Bug report actions require the app window");
      }
      const svc = service();
      if (!svc) {
        return {
          ok: false,
          error: { code: "unknown", message: "Bug reporting is not ready yet." },
        };
      }
      try {
        return await run(svc, args);
      } catch (err) {
        return {
          ok: false,
          error: {
            code: "unknown",
            message: err instanceof Error ? err.message : "Invalid bug report request.",
          },
        };
      }
    });
  };

  const need = <T>(val: unknown, check: (v: unknown) => v is T, label: string): T => {
    if (!check(val)) throw new Error(`Invalid ${label}`);
    return val;
  };

  handle("bug-reports:open", (svc, [input]) => svc.open(parseOpenInput(input)));
  handle("bug-reports:list", (svc) => svc.list());
  handle("bug-reports:edit", (svc, [id, rev, patch]) =>
    svc.edit(need(id, isReportId, "report id"), need(rev, isRev, "revision"), parseEditPatch(patch)),
  );
  handle("bug-reports:capture", (svc, [id, area, covers]) =>
    svc.capture(need(id, isReportId, "report id"), parseCaptureRect(area), parseMarks(covers)),
  );
  handle("bug-reports:apply-marks", (svc, [id, rev, marks]) =>
    svc.applyMarks(need(id, isReportId, "report id"), need(rev, isRev, "revision"), parseMarks(marks)),
  );
  handle("bug-reports:remove-capture", (svc, [id]) =>
    svc.removeCapture(need(id, isReportId, "report id")),
  );
  handle("bug-reports:related", (svc, [id]) => svc.related(need(id, isReportId, "report id")));
  handle("bug-reports:review", (svc, [id, rev]) =>
    svc.review(need(id, isReportId, "report id"), need(rev, isRev, "revision")),
  );
  handle("bug-reports:publish", (svc, [id, approvalHash]) =>
    svc.publish(need(id, isReportId, "report id"), need(approvalHash, isApprovalHash, "approval hash")),
  );
  handle("bug-reports:open-in-github", (svc, [id, approvalHash]) =>
    svc.openInGitHub(need(id, isReportId, "report id"), need(approvalHash, isApprovalHash, "approval hash")),
  );
  handle("bug-reports:remove-picture", (svc, [id]) =>
    svc.removePicture(need(id, isReportId, "report id")),
  );
  handle("bug-reports:discard", (svc, [id]) => svc.discard(need(id, isReportId, "report id")));
}

const DEFAULT_BUG_REPOSITORY = "jshreyansh/feynest";
const DEFAULT_ACK_TIMEOUT_MS = 1500;

/**
 * Fallback GitHub new-issue URL used ONLY when the renderer window is dead or
 * unresponsive. Prefills ONLY Feynest version and macOS/OS version.
 */
export function buildDeadWindowGitHubUrl(input: {
  appVersion: string;
  osVersion: string;
  repository?: string;
  platform?: NodeJS.Platform;
}): string {
  const repo = input.repository ?? DEFAULT_BUG_REPOSITORY;
  const url = new URL(`https://github.com/${repo}/issues/new`);
  const osLabel = (input.platform ?? process.platform) === "darwin" ? "macOS version" : "OS version";
  url.searchParams.set(
    "body",
    `Feynest version: ${input.appVersion}\n${osLabel}: ${input.osVersion}\n`,
  );
  return url.toString();
}

export interface BugReportFallbackWindow {
  isDestroyed(): boolean;
  webContents: {
    isDestroyed(): boolean;
    isCrashed(): boolean;
    send(channel: string, payload?: unknown): void;
  };
}

export interface BugReportFallbackIpc {
  on(
    channel: string,
    listener: (event: { sender: unknown }, nonce?: unknown) => void,
  ): unknown;
  removeListener(
    channel: string,
    listener: (event: { sender: unknown }, nonce?: unknown) => void,
  ): unknown;
}

/**
 * Sends `bug-report:open` to `mainWindow` and waits up to 1.5s for renderer
 * acknowledgement (`bug-report:open-ack`). If the window is dead or unresponsive,
 * opens GitHub's new-issue page with only Feynest version + macOS version.
 */
export function openBugReportWithFallback(opts: {
  mainWindow: BugReportFallbackWindow | null;
  ipcMain: BugReportFallbackIpc;
  openExternal: (url: string) => Promise<void> | void;
  appVersion: string;
  osVersion: string;
  repository?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
}): Promise<{ acknowledged: boolean; fallbackUrl?: string }> {
  const openFallback = async (): Promise<{ acknowledged: boolean; fallbackUrl: string }> => {
    const fallbackUrl = buildDeadWindowGitHubUrl({
      appVersion: opts.appVersion,
      osVersion: opts.osVersion,
      repository: opts.repository,
      platform: opts.platform,
    });
    await opts.openExternal(fallbackUrl);
    return { acknowledged: false, fallbackUrl };
  };

  const win = opts.mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isCrashed()) {
    return openFallback();
  }

  const nonce = crypto.randomBytes(12).toString("hex");
  const timeoutMs = opts.timeoutMs ?? DEFAULT_ACK_TIMEOUT_MS;

  return new Promise((resolve) => {
    let settled = false;
    const onAck = (event: { sender: unknown }, ackNonce?: unknown) => {
      if (settled) return;
      if (event.sender !== win.webContents) return;
      if (ackNonce !== undefined && ackNonce !== "" && ackNonce !== nonce) return;
      settled = true;
      clearTimeout(timer);
      opts.ipcMain.removeListener("bug-report:open-ack", onAck);
      resolve({ acknowledged: true });
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      opts.ipcMain.removeListener("bug-report:open-ack", onAck);
      void openFallback().then(resolve);
    }, timeoutMs);

    opts.ipcMain.on("bug-report:open-ack", onAck);
    try {
      win.webContents.send("bug-report:open", { nonce });
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        opts.ipcMain.removeListener("bug-report:open-ack", onAck);
        void openFallback().then(resolve);
      }
    }
  });
}
