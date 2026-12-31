/**
 * Pure contract for Feynest In-App GitHub Bug Reporter (Phase 1).
 *
 * Shared by desktop main process, React sheet, and `feynest-cloud` Workers.
 * Invariants:
 *  - Bytes approved by the user are the exact bytes sent (`approvalHash`).
 *  - `lintIssue()` validates both on Mac and server (refuses, never silently edits).
 *  - No agent can publish, upload, or approve a report at any permission level.
 */

import type { VisualMark } from "./mark.js";

export const BUG_REPORT_LIMITS = {
  titleMax: 120,
  bodyMax: 4000,
  imageMaxBytes: 4 * 1024 * 1024,
  imageMaxEdgePx: 2000,
  githubUrlMaxChars: 7000,
  draftExpiryDays: 14,
} as const;

export const BUG_AREAS = [
  "canvas",
  "grid",
  "chat",
  "terminal",
  "browser",
  "changes",
  "memory",
  "tasks",
  "phone",
  "account",
  "other",
] as const;

export type BugArea = (typeof BUG_AREAS)[number];

export type ReportState =
  | "draft"
  | "reviewed"
  | "publishing"
  | "filed"
  | "uncertain"
  | "failed";

export type ReportProblemCode =
  | "lint_failed"
  | "rate_limited"
  | "feature_closed"
  | "sign_in_required"
  | "pictures_disabled"
  | "invalid_challenge"
  | "network_error"
  | "server_refused"
  | "capture_locked"
  | "approval_stale"
  | "unknown";

export interface DiagnosticFact {
  key: string;
  label: string;
  value: string;
}

export type BugCredit =
  | { mode: "none" }
  | { mode: "self" | "verified"; handle: string };

export interface BugReportAsset {
  id: string;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
  /** Public asset URL when published (deterministic from asset id). */
  publicUrl?: string;
}

export interface BugReport {
  id: string;
  rev: number;
  state: ReportState;
  origin: { by: "you" } | { by: "agent"; terminalId: string; agentName?: string };
  title: string;
  body: string;
  area: BugArea;
  diagnostics: { include: boolean; facts: DiagnosticFact[] };
  credit: BugCredit;
  asset?: BugReportAsset;
  marks?: VisualMark[];
  approval?: { rev: number; hash: string; at: number };
  receipt?: { number: number; url: string; pictureRemoved?: boolean };
  problem?: { code: ReportProblemCode; message: string; retryAt?: number };
  createdAt: number;
  updatedAt: number;
}

export interface BugReportEdit {
  title?: string;
  body?: string;
  area?: BugArea;
  includeDiagnostics?: boolean;
  credit?: BugCredit;
}

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturePreview {
  report: BugReport;
  /** Data URL of the covered preview PNG (never the uncovered original). */
  previewDataUrl: string;
  marks: VisualMark[];
}

export interface RelatedIssue {
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
  updatedAt: string;
}

export interface IssuePreview {
  report: BugReport;
  repository: string;
  title: string;
  body: string;
  labels: string[];
  approvalHash: string;
  previewDataUrl?: string;
}

export interface BugReportResult<T> {
  ok: boolean;
  data?: T;
  error?: { code: ReportProblemCode; message: string; retryAt?: number };
}

export interface BugReportsApi {
  open(input?: { area?: BugArea; failure?: string }): Promise<BugReportResult<BugReport>>;
  list(): Promise<BugReportResult<BugReport[]>>;
  edit(id: string, rev: number, patch: BugReportEdit): Promise<BugReportResult<BugReport>>;
  capture(id: string, area: CaptureRect, covers: VisualMark[]): Promise<BugReportResult<CapturePreview>>;
  applyMarks(id: string, rev: number, marks: VisualMark[]): Promise<BugReportResult<CapturePreview>>;
  removeCapture(id: string): Promise<BugReportResult<BugReport>>;
  related(id: string): Promise<BugReportResult<RelatedIssue[]>>;
  review(id: string, rev: number): Promise<BugReportResult<IssuePreview>>;
  publish(id: string, approvalHash: string): Promise<BugReportResult<BugReport>>;
  openInGitHub(id: string, approvalHash: string): Promise<BugReportResult<{ copied: boolean; url: string }>>;
  removePicture(id: string): Promise<BugReportResult<BugReport>>;
  discard(id: string): Promise<BugReportResult<void>>;
  onChanged(listener: (reports: BugReport[]) => void): () => void;
}

// ── Pure Escaping, Rendering, Linting & Hashing ──────────────────────────────

/** Escape unverified @mentions and bare #123 / owner/repo#123 refs in prose before preview. */
export function escapeUntrustedRefs(text: string): string {
  return text
    .replace(/(^|[\s(])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/g, "$1`@ $2`")
    .replace(/(^|[\s(])([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d+)\b/g, "$1`$2`")
    .replace(/(^|[\s(])(#\d+)\b/g, "$1`$2`");
}

export function reportMarker(reportId: string): string {
  return `<!-- feynest-report:${reportId} -->`;
}

export function labelsForReport(report: Pick<BugReport, "area" | "diagnostics">): string[] {
  const labels = ["from-app", "needs-triage", `area:${report.area}`, "os:macos"];
  const channel = report.diagnostics.include
    ? report.diagnostics.facts.find((f) => f.key === "channel")?.value
    : undefined;
  if (channel && /^[a-z0-9-]+$/.test(channel)) labels.push(`channel:${channel}`);
  return labels;
}

/** Deterministic GitHub issue markdown rendered identically on Mac and server. */
export function renderIssue(
  report: Pick<BugReport, "id" | "title" | "body" | "area" | "diagnostics" | "credit" | "asset">,
  assetPublicBaseUrl = "https://artifacts.feynest.si",
): { title: string; body: string; labels: string[] } {
  const title = report.title.trim();
  const sections: string[] = [];
  sections.push(escapeUntrustedRefs(report.body.trim()));

  if (report.asset) {
    const imgUrl = report.asset.publicUrl ?? `${assetPublicBaseUrl.replace(/\/$/, "")}/report-assets/${report.asset.id}.png`;
    sections.push(`### Picture\n\n![Report attachment](${imgUrl})`);
  }

  if (report.diagnostics.include && report.diagnostics.facts.length > 0) {
    const rows = report.diagnostics.facts
      .map((f) => `- **${f.label}:** ${f.value}`)
      .join("\n");
    sections.push(`### Technical details\n\n${rows}`);
  }

  if (report.credit.mode === "verified" && report.credit.handle.trim()) {
    sections.push(`Reported by @${report.credit.handle.trim().replace(/^@/, "")}`);
  } else if (report.credit.mode === "self" && report.credit.handle.trim()) {
    const clean = report.credit.handle.trim().replace(/["\r\n]/g, "");
    sections.push(`Reported by "${clean}" (not verified)`);
  }

  sections.push(reportMarker(report.id));
  return {
    title,
    body: sections.filter(Boolean).join("\n\n"),
    labels: labelsForReport(report),
  };
}

export interface LintViolation {
  field: "title" | "body" | "asset";
  reason: string;
}

const BIDI_OR_CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/;
const SECRET_LEAK_RE = /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|fs_[A-Za-z0-9_-]{20,}|adm_[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16})\b/;
const RAW_HTML_RE = /<(?!\!--\s*feynest-report:br_[A-Za-z0-9_-]+\s*-->)[A-Za-z!/][^>]*>/;

/** Validates rendered issue bytes identically on desktop and cloud (refuses, never rewrites). */
export function lintIssue(input: {
  reportId: string;
  title: string;
  body: string;
  allowedImageUrl?: string | null;
  verifiedCreditHandle?: string | null;
}): LintViolation[] {
  const errors: LintViolation[] = [];
  const title = input.title.trim();
  const body = input.body.trim();

  if (!title) errors.push({ field: "title", reason: "Title is required." });
  if (title.length > BUG_REPORT_LIMITS.titleMax) {
    errors.push({ field: "title", reason: `Title exceeds ${BUG_REPORT_LIMITS.titleMax} characters.` });
  }
  if (!body) errors.push({ field: "body", reason: "Description is required." });
  if (body.length > BUG_REPORT_LIMITS.bodyMax + 1500) {
    errors.push({ field: "body", reason: "Rendered report body is too long." });
  }
  if (BIDI_OR_CTRL_RE.test(title) || BIDI_OR_CTRL_RE.test(body)) {
    errors.push({ field: "body", reason: "Control or bidirectional override characters are not allowed." });
  }
  if (SECRET_LEAK_RE.test(title) || SECRET_LEAK_RE.test(body)) {
    errors.push({ field: "body", reason: "Possible secret or token detected. Remove or scrub it before posting." });
  }
  if (RAW_HTML_RE.test(body)) {
    errors.push({ field: "body", reason: "HTML tags are not allowed in bug reports." });
  }
  if (!body.includes(reportMarker(input.reportId))) {
    errors.push({ field: "body", reason: "Missing report idempotency marker." });
  }
  // Verify every markdown image matches the report's own allowed asset URL.
  const imgRe = /!\[[^\]]*\]\(([^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = imgRe.exec(body)) !== null) {
    if (!input.allowedImageUrl || m[1] !== input.allowedImageUrl) {
      errors.push({ field: "asset", reason: "External images are not allowed in bug reports." });
    }
  }
  // Check unescaped @mentions outside backticks (only verified credit is permitted).
  const withoutCode = body.replace(/`[^`]*`/g, "");
  const mentionRe = /(^|[\s(])@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/g;
  while ((m = mentionRe.exec(withoutCode)) !== null) {
    const handle = m[2];
    if (!input.verifiedCreditHandle || handle.toLowerCase() !== input.verifiedCreditHandle.toLowerCase()) {
      errors.push({ field: "body", reason: `Unverified @${handle} mention is not allowed.` });
    }
  }

  return errors;
}

/** Canonical preimage hashed with SHA-256 to lock exact user approval bytes. */
export function approvalPreimage(input: {
  reportId: string;
  title: string;
  body: string;
  labels: readonly string[];
  assetSha256?: string | null;
}): string {
  return JSON.stringify({
    v: 1,
    id: input.reportId,
    title: input.title,
    body: input.body,
    labels: [...input.labels],
    asset: input.assetSha256 ?? null,
  });
}

/** Pure WebCrypto / Node-compatible SHA-256 hex digest of the approval preimage. */
export async function computeApprovalHash(input: {
  reportId: string;
  title: string;
  body: string;
  labels: readonly string[];
  assetSha256?: string | null;
}): Promise<string> {
  const bytes = new TextEncoder().encode(approvalPreimage(input));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Builds a safe "Open in GitHub instead" URL without silent body truncation. */
export function buildManualGitHubIssueUrl(input: {
  repository: string;
  title: string;
  body: string;
  labels?: readonly string[];
}): { url: string; bodyIncludedInUrl: boolean } {
  const base = `https://github.com/${input.repository}/issues/new`;
  const full = new URL(base);
  full.searchParams.set("title", input.title);
  if (input.labels && input.labels.length > 0) {
    full.searchParams.set("labels", input.labels.join(","));
  }
  full.searchParams.set("body", input.body);
  if (full.toString().length <= BUG_REPORT_LIMITS.githubUrlMaxChars) {
    return { url: full.toString(), bodyIncludedInUrl: true };
  }
  // Never truncate silently: open with title only and copy full body to clipboard.
  const titleOnly = new URL(base);
  titleOnly.searchParams.set("title", input.title);
  if (input.labels && input.labels.length > 0) {
    titleOnly.searchParams.set("labels", input.labels.join(","));
  }
  return { url: titleOnly.toString(), bodyIncludedInUrl: false };
}

/** State transition guard for the BugReport state machine. */
export function canTransitionReport(from: ReportState, to: ReportState): boolean {
  switch (from) {
    case "draft":
      return to === "reviewed" || to === "draft";
    case "reviewed":
      return to === "draft" || to === "publishing";
    case "publishing":
      return to === "filed" || to === "failed" || to === "uncertain";
    case "uncertain":
      return to === "filed" || to === "failed";
    case "failed":
      return to === "draft";
    case "filed":
      return false;
  }
}
