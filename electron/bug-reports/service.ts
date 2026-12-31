/**
 * Main-process Feynest Bug Report Service (§2.4–§2.8).
 *
 * Implements the durable state machine behind `window.feynest.bugReports`
 * plus the read-only/draft-only agent entry points (`diagnoseForAgent`,
 * `upsertAgentDraft`).
 *
 * Security & truth invariants:
 *  - Opening, editing, capturing, and reviewing make ZERO network calls.
 *  - Only `related()` and `publish()` / `removePicture()` / startup reconciliation
 *    contact the cloud.
 *  - `state = "publishing"` is persisted to disk BEFORE any network call.
 *  - On startup, any leftover `publishing` record becomes `uncertain` and is
 *    reconciled against the server (never blind retried).
 *  - No agent method can approve, publish, upload, or attach pictures.
 *  - An agent edit after user review clears `approval` and returns state to `draft`.
 */

import crypto from "node:crypto";
import {
  BUG_AREAS,
  BUG_REPORT_LIMITS,
  buildManualGitHubIssueUrl,
  canTransitionReport,
  computeApprovalHash,
  lintIssue,
  renderIssue,
  type BugArea,
  type BugReport,
  type BugReportEdit,
  type BugReportResult,
  type CapturePreview,
  type CaptureRect,
  type DiagnosticFact,
  type IssuePreview,
  type RelatedIssue,
  type ReportProblemCode,
} from "../../shared/bug-report";
import type { VisualMark } from "../../shared/mark";
import { BugReportCaptureManager, CaptureError } from "./capture";
import { BugReportClient } from "./client";
import { collectDiagnostics, type DiagnoseInput } from "./diagnose";
import { solvePow } from "./pow";
import { scrubText, type ScrubContext } from "./scrub";
import { BugReportStore } from "./store";

const DEFAULT_REPOSITORY = "jshreyansh/feynest";
const DEFAULT_ASSETS_BASE_URL = "https://artifacts.feynest.si";

export interface BugReportServiceDeps {
  store: BugReportStore;
  capture: BugReportCaptureManager;
  client: BugReportClient;
  getDiagnosticsInput: (area?: BugArea, failure?: string) => DiagnoseInput;
  getScrubContext: () => ScrubContext;
  getAuthToken: () => string | null;
  openExternal: (url: string) => Promise<void>;
  writeClipboard: (text: string) => void;
  repository?: string;
  assetPublicBaseUrl?: string;
  now?: () => number;
  onAgentDraftSettled?: (
    terminalId: string,
    report: BugReport,
    outcome: "filed" | "discarded",
  ) => void;
}

export interface AgentDiagnoseResult {
  areas: readonly BugArea[];
  facts: DiagnosticFact[];
}

export interface AgentDraftResult {
  status: "waiting_for_you";
  reportId: string;
  rev: number;
  state: "draft";
  area: BugArea;
  updatedExisting: boolean;
  message: string;
}

function ok<T>(data: T): BugReportResult<T> {
  return { ok: true, data };
}

function fail<T>(code: ReportProblemCode, message: string, retryAt?: number): BugReportResult<T> {
  return { ok: false, error: { code, message, ...(retryAt ? { retryAt } : {}) } };
}

function validArea(raw: unknown): BugArea {
  return typeof raw === "string" && (BUG_AREAS as readonly string[]).includes(raw)
    ? (raw as BugArea)
    : "other";
}

function newReportId(): string {
  return `br_${crypto.randomBytes(16).toString("hex")}`;
}

function newReportKey(): string {
  return crypto.randomBytes(32).toString("base64url");
}

function newAssetId(): string {
  return `ra_${crypto.randomBytes(16).toString("hex")}`;
}

function minimizeFiledReport(report: BugReport, receipt: { number: number; url: string }): BugReport {
  return {
    ...report,
    state: "filed",
    body: "",
    diagnostics: { include: false, facts: [] },
    credit: { mode: "none" },
    marks: undefined,
    approval: undefined,
    problem: undefined,
    receipt,
  };
}

export class BugReportService {
  private readonly repository: string;
  private readonly assetPublicBaseUrl: string;
  private readonly now: () => number;
  private readonly inFlightCapture = new Set<string>();
  private readonly inFlightPublish = new Set<string>();
  private readonly inFlightReconcile = new Set<string>();
  private stopped = false;

  constructor(private readonly deps: BugReportServiceDeps) {
    this.repository = deps.repository ?? DEFAULT_REPOSITORY;
    this.assetPublicBaseUrl = (deps.assetPublicBaseUrl ?? DEFAULT_ASSETS_BASE_URL).replace(/\/$/, "");
    this.now = deps.now ?? Date.now;
  }

  /**
   * Startup hook: transitions any leftover `publishing` records on disk to
   * `uncertain` and reconciles all `uncertain` records against the server.
   */
  start(): void {
    this.deps.store.pruneExpired();
    this.deps.store.recoverInFlight();
    for (const id of this.deps.store.uncertainIds()) {
      void this.reconcileUncertain(id);
    }
  }

  stop(): void {
    this.stopped = true;
    this.deps.capture.clearAll();
  }

  // ── User-facing API (called ONLY via app-window IPC) ─────────────────────

  async open(input?: { area?: BugArea; failure?: string }): Promise<BugReportResult<BugReport>> {
    const area = validArea(input?.area);
    const scrubCtx = this.deps.getScrubContext();
    const rawFailure = typeof input?.failure === "string" ? input.failure.trim() : "";
    const scrubbedFailure = rawFailure ? scrubText(rawFailure, scrubCtx).text : "";

    const ts = this.now();
    const facts = collectDiagnostics(this.deps.getDiagnosticsInput(area, rawFailure || undefined));
    const report: BugReport = {
      id: newReportId(),
      rev: 1,
      state: "draft",
      origin: { by: "you" },
      title: scrubbedFailure ? scrubbedFailure.slice(0, BUG_REPORT_LIMITS.titleMax) : "",
      body: scrubbedFailure ? `Observed failure: ${scrubbedFailure}`.slice(0, BUG_REPORT_LIMITS.bodyMax) : "",
      area,
      diagnostics: { include: true, facts },
      credit: { mode: "none" },
      createdAt: ts,
      updatedAt: ts,
    };

    const saved = this.deps.store.put({ report, reportKey: newReportKey() });
    return ok(saved);
  }

  async list(): Promise<BugReportResult<BugReport[]>> {
    this.deps.store.pruneExpired();
    return ok(this.deps.store.list());
  }

  async edit(id: string, rev: number, patch: BugReportEdit): Promise<BugReportResult<BugReport>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.rev !== rev) return fail("approval_stale", "Draft has changed; refresh before editing.");
    if (cur.state === "publishing" || cur.state === "filed" || cur.state === "uncertain") {
      return fail("unknown", `Cannot edit a report in "${cur.state}" state.`);
    }

    const scrubCtx = this.deps.getScrubContext();
    const nextTitle =
      patch.title !== undefined
        ? scrubText(patch.title, scrubCtx).text.slice(0, BUG_REPORT_LIMITS.titleMax)
        : cur.title;
    const nextBody =
      patch.body !== undefined
        ? scrubText(patch.body, scrubCtx).text.slice(0, BUG_REPORT_LIMITS.bodyMax)
        : cur.body;
    const nextArea = patch.area !== undefined ? validArea(patch.area) : cur.area;
    const nextFacts =
      patch.area !== undefined && nextArea !== cur.area
        ? collectDiagnostics(this.deps.getDiagnosticsInput(nextArea))
        : cur.diagnostics.facts;

    const next: BugReport = {
      ...cur,
      rev: cur.rev + 1,
      state: "draft",
      approval: undefined,
      problem: undefined,
      title: nextTitle,
      body: nextBody,
      area: nextArea,
      diagnostics: {
        include: patch.includeDiagnostics ?? cur.diagnostics.include,
        facts: nextFacts,
      },
      credit: patch.credit ?? cur.credit,
      updatedAt: this.now(),
    };

    const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });
    return ok(saved);
  }

  async capture(
    id: string,
    area: CaptureRect,
    covers: VisualMark[],
  ): Promise<BugReportResult<CapturePreview>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.state === "publishing" || cur.state === "filed" || cur.state === "uncertain") {
      return fail("unknown", `Cannot attach a picture in "${cur.state}" state.`);
    }

    if (this.inFlightCapture.has(id)) return fail("unknown", "A picture is already being captured.");
    this.inFlightCapture.add(id);
    try {
      const rendered = await this.deps.capture.capture(id, area, covers);
      const latest = this.deps.store.get(id)?.report;
      if (!latest || latest.rev !== cur.rev || latest.state !== cur.state) {
        this.deps.capture.dropSession(id);
        return fail("approval_stale", "Draft changed during capture. Capture again.");
      }
      const assetId = newAssetId();
      if (cur.asset) {
        this.deps.store.deleteAssetPng(cur.asset.id);
      }
      this.deps.store.writeAssetPng(assetId, rendered.png);

      const next: BugReport = {
        ...cur,
        rev: cur.rev + 1,
        state: "draft",
        approval: undefined,
        problem: undefined,
        marks: rendered.marks,
        asset: {
          id: assetId,
          sha256: rendered.sha256,
          bytes: rendered.bytes,
          width: rendered.width,
          height: rendered.height,
          publicUrl: `${this.assetPublicBaseUrl}/report-assets/${assetId}.png`,
        },
        updatedAt: this.now(),
      };
      const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });
      return ok({ report: saved, previewDataUrl: rendered.previewDataUrl, marks: rendered.marks });
    } catch (err) {
      if (err instanceof CaptureError) {
        return fail(err.code, err.message);
      }
      return fail("unknown", err instanceof Error ? err.message : "Failed to capture screenshot.");
    } finally {
      this.inFlightCapture.delete(id);
    }
  }

  async applyMarks(
    id: string,
    rev: number,
    marks: VisualMark[],
  ): Promise<BugReportResult<CapturePreview>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.rev !== rev) return fail("approval_stale", "Draft has changed.");
    if (cur.state === "publishing" || cur.state === "filed" || cur.state === "uncertain") {
      return fail("unknown", `Cannot edit marks in "${cur.state}" state.`);
    }
    if (!cur.asset) {
      return fail("unknown", "This report has no picture to mark.");
    }

    try {
      const rendered = this.deps.capture.applyMarks(id, marks);
      this.deps.store.writeAssetPng(cur.asset.id, rendered.png);

      const next: BugReport = {
        ...cur,
        rev: cur.rev + 1,
        state: "draft",
        approval: undefined,
        problem: undefined,
        marks: rendered.marks,
        asset: {
          ...cur.asset,
          sha256: rendered.sha256,
          bytes: rendered.bytes,
          width: rendered.width,
          height: rendered.height,
        },
        updatedAt: this.now(),
      };
      const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });
      return ok({ report: saved, previewDataUrl: rendered.previewDataUrl, marks: rendered.marks });
    } catch (err) {
      if (err instanceof CaptureError) {
        return fail(err.code, err.message);
      }
      return fail("unknown", err instanceof Error ? err.message : "Failed to apply marks.");
    }
  }

  async removeCapture(id: string): Promise<BugReportResult<BugReport>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.state === "publishing" || cur.state === "filed" || cur.state === "uncertain") {
      return fail("unknown", `Cannot remove picture in "${cur.state}" state.`);
    }
    this.deps.capture.dropSession(id);
    if (cur.asset) {
      this.deps.store.deleteAssetPng(cur.asset.id);
    }
    const next: BugReport = {
      ...cur,
      rev: cur.rev + 1,
      state: "draft",
      approval: undefined,
      asset: undefined,
      marks: undefined,
      updatedAt: this.now(),
    };
    const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });
    return ok(saved);
  }

  /** First permitted network action: searches related issues using the scrubbed title only. */
  async related(id: string): Promise<BugReportResult<RelatedIssue[]>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const scrubbedTitle = scrubText(stored.report.title, this.deps.getScrubContext()).text.trim();
    if (!scrubbedTitle) return ok([]);

    const res = await this.deps.client.searchRelated(scrubbedTitle, this.deps.getAuthToken());
    if (res.kind === "ok") return ok(res.data);
    return fail(res.code, res.message, res.retryAt);
  }

  /**
   * Freezes the exact bytes to be posted, runs scrub + lint + final solid rasterization
   * (dropping the in-memory original), and computes the SHA-256 approval hash.
   * Makes ZERO network calls.
   */
  async review(id: string, rev: number): Promise<BugReportResult<IssuePreview>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.rev !== rev) return fail("approval_stale", "Draft has changed; review the latest version.");
    if (cur.state !== "reviewed" && !canTransitionReport(cur.state, "reviewed")) {
      return fail("unknown", `Cannot review a report in "${cur.state}" state.`);
    }

    const scrubCtx = this.deps.getScrubContext();
    const scrubbedTitle = scrubText(cur.title, scrubCtx).text.slice(0, BUG_REPORT_LIMITS.titleMax);
    const scrubbedBody = scrubText(cur.body, scrubCtx).text.slice(0, BUG_REPORT_LIMITS.bodyMax);

    let asset = cur.asset;
    let previewDataUrl: string | undefined;

    if (asset) {
      const finalized = this.deps.capture.finalizeForReview(id, cur.marks ?? []);
      if (finalized) {
        this.deps.store.writeAssetPng(asset.id, finalized.png);
        asset = {
          ...asset,
          sha256: finalized.sha256,
          bytes: finalized.bytes,
          width: finalized.width,
          height: finalized.height,
        };
        previewDataUrl = finalized.previewDataUrl;
      } else {
        const diskPng = this.deps.store.readAssetPng(asset.id);
        if (!diskPng) {
          return fail("unknown", "The redacted picture is missing from disk. Capture it again or remove it.");
        }
        const sha = crypto.createHash("sha256").update(diskPng).digest("hex");
        asset = { ...asset, sha256: sha, bytes: diskPng.byteLength };
        previewDataUrl = `data:image/png;base64,${diskPng.toString("base64")}`;
      }
    }

    const candidate: BugReport = {
      ...cur,
      title: scrubbedTitle,
      body: scrubbedBody,
      asset,
    };

    const rendered = renderIssue(candidate, this.assetPublicBaseUrl);
    const allowedImageUrl = asset
      ? (asset.publicUrl ?? `${this.assetPublicBaseUrl}/report-assets/${asset.id}.png`)
      : null;

    const violations = lintIssue({
      reportId: candidate.id,
      title: rendered.title,
      body: rendered.body,
      allowedImageUrl,
      verifiedCreditHandle: candidate.credit.mode === "verified" ? candidate.credit.handle : null,
    });
    if (violations.length > 0) {
      return fail("lint_failed", violations[0].reason);
    }

    const approvalHash = await computeApprovalHash({
      reportId: candidate.id,
      title: rendered.title,
      body: rendered.body,
      labels: rendered.labels,
      assetSha256: asset?.sha256 ?? null,
    });

    const latest = this.deps.store.get(id)?.report;
    if (!latest || latest.rev !== cur.rev || latest.state !== cur.state) {
      return fail("approval_stale", "Draft changed during review. Review again.");
    }

    const next: BugReport = {
      ...candidate,
      state: "reviewed",
      approval: { rev: candidate.rev, hash: approvalHash, at: this.now() },
      problem: undefined,
      updatedAt: this.now(),
    };
    const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });

    return ok({
      report: saved,
      repository: this.repository,
      title: rendered.title,
      body: rendered.body,
      labels: rendered.labels,
      approvalHash,
      ...(previewDataUrl ? { previewDataUrl } : {}),
    });
  }

  /**
   * Second permitted network action: posts the exact user-approved bytes to GitHub
   * via Feynest cloud. Persists `state = "publishing"` to disk BEFORE any network call.
   */
  async publish(id: string, approvalHash: string): Promise<BugReportResult<BugReport>> {
    if (this.inFlightPublish.has(id)) {
      return fail("unknown", "This report is already being posted.");
    }
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (
      cur.state !== "reviewed" ||
      !cur.approval ||
      cur.approval.rev !== cur.rev ||
      cur.approval.hash !== approvalHash
    ) {
      return fail("approval_stale", "Review the latest draft before posting.");
    }
    if (!canTransitionReport(cur.state, "publishing")) {
      return fail("unknown", `Cannot publish from "${cur.state}" state.`);
    }

    // Re-verify exact rendered bytes and asset hash before committing to publish.
    const rendered = renderIssue(cur, this.assetPublicBaseUrl);
    const allowedImageUrl = cur.asset
      ? (cur.asset.publicUrl ?? `${this.assetPublicBaseUrl}/report-assets/${cur.asset.id}.png`)
      : null;
    const violations = lintIssue({
      reportId: cur.id,
      title: rendered.title,
      body: rendered.body,
      allowedImageUrl,
      verifiedCreditHandle: cur.credit.mode === "verified" ? cur.credit.handle : null,
    });
    if (violations.length > 0) {
      return fail("lint_failed", violations[0].reason);
    }

    let pngBytes: Buffer | null = null;
    if (cur.asset) {
      pngBytes = this.deps.store.readAssetPng(cur.asset.id);
      if (!pngBytes) {
        return fail("approval_stale", "Redacted picture is missing. Review the draft again.");
      }
      const actualSha = crypto.createHash("sha256").update(pngBytes).digest("hex");
      if (actualSha !== cur.asset.sha256) {
        return fail("approval_stale", "Picture bytes changed since review. Review again.");
      }
    }

    const recomputedHash = await computeApprovalHash({
      reportId: cur.id,
      title: rendered.title,
      body: rendered.body,
      labels: rendered.labels,
      assetSha256: cur.asset?.sha256 ?? null,
    });
    if (recomputedHash !== approvalHash) {
      return fail("approval_stale", "Report contents changed since review. Review again.");
    }

    const latest = this.deps.store.get(id)?.report;
    if (this.inFlightPublish.has(id) || !latest || latest.state !== "reviewed" ||
        latest.rev !== cur.rev || latest.approval?.hash !== approvalHash) {
      return fail("approval_stale", "Draft changed before posting. Review again.");
    }

    // CRITICAL INVARIANT: Persist `publishing` to disk BEFORE making ANY network call!
    const publishingReport = this.deps.store.put({
      report: {
        ...cur,
        state: "publishing",
        problem: undefined,
        updatedAt: this.now(),
      },
      reportKey: stored.reportKey,
    });

    this.inFlightPublish.add(id);
    try {
      const token = this.deps.getAuthToken();

      // Signed-out use: request and solve proof-of-work challenge off main's event loop.
      let install: { id: string; challengeId: string; nonce: string } | undefined;
      if (!token) {
        const installId = this.deps.store.getOrCreateInstallId();
        const ch = await this.deps.client.requestChallenge(installId);
        if (ch.kind === "refused") {
          const failed = this.markFailed(publishingReport, stored.reportKey, ch.code, ch.message, ch.retryAt);
          return ok(failed);
        }
        if (ch.kind === "uncertain") {
          // Challenge request never touched GitHub, so definite failure is safe?
          // Keep consistent: no reservation was sent yet, so failed (user can try again).
          const failed = this.markFailed(publishingReport, stored.reportKey, ch.code, ch.message, ch.retryAt);
          return ok(failed);
        }
        let solution: Awaited<ReturnType<typeof solvePow>>;
        try {
          solution = await solvePow({
            salt: ch.data.salt,
            installId,
            reportId: publishingReport.id,
            bits: ch.data.bits,
          });
        } catch (error) {
          return ok(this.markFailed(publishingReport, stored.reportKey, "network_error",
            error instanceof Error ? error.message : "Could not prepare report submission."));
        }
        install = {
          id: installId,
          challengeId: ch.data.challengeId,
          nonce: solution.nonce,
        };
      }

      // 1. Reserve report id & quota.
      const reserved = await this.deps.client.reserve(
        {
          reportId: publishingReport.id,
          reportKey: stored.reportKey,
          title: rendered.title,
          body: rendered.body,
          labels: rendered.labels,
          ...(publishingReport.asset
            ? {
                asset: {
                  id: publishingReport.asset.id,
                  sha256: publishingReport.asset.sha256,
                  bytes: publishingReport.asset.bytes,
                  width: publishingReport.asset.width,
                  height: publishingReport.asset.height,
                },
              }
            : {}),
          contentHash: approvalHash,
          ...(install ? { install } : {}),
        },
        token,
      );

      if (reserved.kind === "refused") {
        const failed = this.markFailed(
          publishingReport,
          stored.reportKey,
          reserved.code,
          reserved.message,
          reserved.retryAt,
        );
        return ok(failed);
      }
      if (reserved.kind === "uncertain") {
        const uncertain = this.markUncertain(publishingReport, stored.reportKey, reserved.message);
        return ok(uncertain);
      }

      // Idempotent duplicate hit: already filed on server.
      if (
        reserved.data.existing?.state === "filed" &&
        typeof reserved.data.existing.issueNumber === "number" &&
        typeof reserved.data.existing.issueUrl === "string"
      ) {
        const filed = this.markFiled(publishingReport, stored.reportKey, {
          number: reserved.data.existing.issueNumber,
          url: reserved.data.existing.issueUrl,
        });
        return ok(filed);
      }

      if (reserved.data.existing) {
        return ok(this.markFailed(publishingReport, stored.reportKey, "unknown",
          "An earlier report with this content is still pending. Check that report before posting again."));
      }
      if (reserved.data.reportId !== publishingReport.id) {
        return ok(this.markUncertain(publishingReport, stored.reportKey, "The server returned a different report ID."));
      }
      if (publishingReport.asset && !reserved.data.uploadTicket) {
        return ok(this.markFailed(publishingReport, stored.reportKey, "unknown", "The server did not provide a picture upload ticket."));
      }

      // 2. Upload redacted PNG if attached.
      if (publishingReport.asset && pngBytes && reserved.data.uploadTicket) {
        const uploaded = await this.deps.client.uploadAsset(
          publishingReport.asset.id,
          pngBytes,
          reserved.data.uploadTicket,
          reserved.data.uploadUrl,
        );
        if (uploaded.kind === "refused") {
          const failed = this.markFailed(
            publishingReport,
            stored.reportKey,
            uploaded.code,
            uploaded.message,
            uploaded.retryAt,
          );
          return ok(failed);
        }
        if (uploaded.kind === "uncertain") {
          const uncertain = this.markUncertain(publishingReport, stored.reportKey, uploaded.message);
          return ok(uncertain);
        }
      }

      // 3. Publish reserved report to GitHub.
      const published = await this.deps.client.publish(
        publishingReport.id,
        stored.reportKey,
        approvalHash,
        token,
      );

      if (published.kind === "refused") {
        const failed = this.markFailed(
          publishingReport,
          stored.reportKey,
          published.code,
          published.message,
          published.retryAt,
        );
        return ok(failed);
      }
      if (published.kind === "uncertain" || published.data.state === "uncertain") {
        const uncertain = this.markUncertain(
          publishingReport,
          stored.reportKey,
          "We don't know yet if this was posted. Checking with GitHub.",
        );
        return ok(uncertain);
      }
      if (published.data.state === "rejected") {
        const failed = this.markFailed(
          publishingReport,
          stored.reportKey,
          "server_refused",
          published.data.reason ?? "The report was refused by GitHub.",
        );
        return ok(failed);
      }
      if (
        published.data.state === "filed" &&
        typeof published.data.issueNumber === "number" &&
        typeof published.data.issueUrl === "string"
      ) {
        const filed = this.markFiled(publishingReport, stored.reportKey, {
          number: published.data.issueNumber,
          url: published.data.issueUrl,
        });
        return ok(filed);
      }

      const uncertain = this.markUncertain(
        publishingReport,
        stored.reportKey,
        "We don't know yet if this was posted. Checking with GitHub.",
      );
      return ok(uncertain);
    } finally {
      this.inFlightPublish.delete(id);
    }
  }

  /** Reconciles an `uncertain` report against the server. Never blind-retries publishing. */
  async reconcileUncertain(id: string): Promise<BugReport | null> {
    if (this.stopped || this.inFlightReconcile.has(id)) return null;
    const stored = this.deps.store.get(id);
    if (!stored || stored.report.state !== "uncertain") return stored?.report ?? null;

    this.inFlightReconcile.add(id);
    try {
      const status = await this.deps.client.getStatus(
        id,
        stored.reportKey,
        this.deps.getAuthToken(),
      );
      if (status.kind !== "ok") {
        // Still unknown — stay uncertain.
        return stored.report;
      }
      if (
        status.data.state === "filed" &&
        typeof status.data.issueNumber === "number" &&
        typeof status.data.issueUrl === "string"
      ) {
        return this.markFiled(stored.report, stored.reportKey, {
          number: status.data.issueNumber,
          url: status.data.issueUrl,
        });
      }
      if (status.data.state === "rejected") {
        return this.markFailed(
          stored.report,
          stored.reportKey,
          "server_refused",
          status.data.reason ?? "The report was not created. Your draft is saved.",
        );
      }
      return stored.report;
    } finally {
      this.inFlightReconcile.delete(id);
    }
  }

  async openInGitHub(
    id: string,
    approvalHash: string,
  ): Promise<BugReportResult<{ copied: boolean; url: string }>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (!cur.approval || cur.approval.hash !== approvalHash || cur.approval.rev !== cur.rev) {
      return fail("approval_stale", "Review the draft first.");
    }

    const rendered = renderIssue(cur, this.assetPublicBaseUrl);
    const recomputedHash = await computeApprovalHash({
      reportId: cur.id,
      title: rendered.title,
      body: rendered.body,
      labels: rendered.labels,
      assetSha256: cur.asset?.sha256 ?? null,
    });
    if (recomputedHash !== approvalHash) {
      return fail("approval_stale", "Report changed since review.");
    }

    const latest = this.deps.store.get(id)?.report;
    if (!latest || latest.rev !== cur.rev || latest.approval?.hash !== approvalHash) {
      return fail("approval_stale", "Draft changed since review.");
    }

    const { url, bodyIncludedInUrl } = buildManualGitHubIssueUrl({
      repository: this.repository,
      title: rendered.title,
      body: rendered.body,
      labels: rendered.labels,
    });

    if (!bodyIncludedInUrl) {
      this.deps.writeClipboard(rendered.body);
    }
    await this.deps.openExternal(url);
    return ok({ copied: !bodyIncludedInUrl, url });
  }

  async removePicture(id: string): Promise<BugReportResult<BugReport>> {
    const stored = this.deps.store.get(id);
    if (!stored) return fail("unknown", "Report not found.");
    const cur = stored.report;
    if (cur.state !== "filed" || !cur.receipt) {
      return fail("unknown", "Only pictures on filed reports can be removed from GitHub.");
    }
    const res = await this.deps.client.removePicture(id, stored.reportKey, this.deps.getAuthToken());
    if (res.kind !== "ok") {
      return fail(res.code, res.message, res.retryAt);
    }
    if (cur.asset) {
      this.deps.store.deleteAssetPng(cur.asset.id);
    }
    const next: BugReport = {
      ...cur,
      asset: undefined,
      receipt: { ...cur.receipt, pictureRemoved: true },
      updatedAt: this.now(),
    };
    const saved = this.deps.store.put({ report: next, reportKey: stored.reportKey });
    return ok(saved);
  }

  async discard(id: string): Promise<BugReportResult<void>> {
    const stored = this.deps.store.get(id);
    if (!stored) return ok(undefined);
    if (stored.report.state === "publishing") {
      return fail("unknown", "Cannot discard a report while it is being posted.");
    }
    this.deps.capture.dropSession(id);
    this.deps.store.delete(id);
    if (stored.report.origin.by === "agent") {
      this.deps.onAgentDraftSettled?.(stored.report.origin.terminalId, stored.report, "discarded");
    }
    return ok(undefined);
  }

  // ── Agent-only methods (read-only diagnose + draft-only upsert; NEVER publish!) ──

  diagnoseForAgent(area?: BugArea): AgentDiagnoseResult {
    const resolvedArea = validArea(area);
    const facts = collectDiagnostics(this.deps.getDiagnosticsInput(resolvedArea));
    return {
      areas: BUG_AREAS,
      facts,
    };
  }

  upsertAgentDraft(input: {
    terminalId: string;
    agentName?: string;
    title: string;
    body: string;
    area?: BugArea;
    includeDiagnostics?: boolean;
  }): AgentDraftResult {
    const scrubCtx = this.deps.getScrubContext();
    const title = scrubText(input.title, scrubCtx).text.trim().slice(0, BUG_REPORT_LIMITS.titleMax);
    const body = scrubText(input.body, scrubCtx).text.trim().slice(0, BUG_REPORT_LIMITS.bodyMax);
    const area = validArea(input.area);
    const facts = collectDiagnostics(this.deps.getDiagnosticsInput(area));
    const ts = this.now();

    const existing = this.deps.store.findActiveAgentDraft(input.terminalId);
    if (existing) {
      // Editing after user review MUST clear approval and return state to `draft`.
      const updated: BugReport = {
        ...existing.report,
        rev: existing.report.rev + 1,
        state: "draft",
        approval: undefined,
        problem: undefined,
        title,
        body,
        area,
        diagnostics: {
          include: input.includeDiagnostics ?? existing.report.diagnostics.include,
          facts,
        },
        updatedAt: ts,
      };
      const saved = this.deps.store.put({ report: updated, reportKey: existing.reportKey });
      return {
        status: "waiting_for_you",
        reportId: saved.id,
        rev: saved.rev,
        state: "draft",
        area: saved.area,
        updatedExisting: true,
        message:
          "Updated the bug report draft for the user to review. Waiting for the user — agents cannot publish bug reports.",
      };
    }

    const created: BugReport = {
      id: newReportId(),
      rev: 1,
      state: "draft",
      origin: {
        by: "agent",
        terminalId: input.terminalId,
        ...(input.agentName ? { agentName: input.agentName } : {}),
      },
      title,
      body,
      area,
      diagnostics: {
        include: input.includeDiagnostics ?? true,
        facts,
      },
      credit: { mode: "none" },
      createdAt: ts,
      updatedAt: ts,
    };
    const saved = this.deps.store.put({ report: created, reportKey: newReportKey() });
    return {
      status: "waiting_for_you",
      reportId: saved.id,
      rev: saved.rev,
      state: "draft",
      area: saved.area,
      updatedExisting: false,
      message:
        "Created a bug report draft for the user to review. Waiting for the user — agents cannot publish bug reports.",
    };
  }

  getAgentDraft(terminalId: string): Pick<BugReport, "id" | "rev" | "state" | "area" | "receipt"> | null {
    const found = this.deps.store
      .list()
      .find((r) => r.origin.by === "agent" && r.origin.terminalId === terminalId);
    if (!found) return null;
    return {
      id: found.id,
      rev: found.rev,
      state: found.state,
      area: found.area,
      ...(found.receipt ? { receipt: found.receipt } : {}),
    };
  }

  // ── Internal state transition helpers ────────────────────────────────────

  private markFiled(
    report: BugReport,
    reportKey: string,
    receipt: { number: number; url: string },
  ): BugReport {
    this.deps.capture.dropSession(report.id);
    if (report.asset) {
      this.deps.store.deleteAssetPng(report.asset.id);
    }
    const minimized: BugReport = {
      ...minimizeFiledReport(report, receipt),
      updatedAt: this.now(),
    };
    const saved = this.deps.store.put({ report: minimized, reportKey });
    if (saved.origin.by === "agent") {
      this.deps.onAgentDraftSettled?.(saved.origin.terminalId, saved, "filed");
    }
    return saved;
  }

  private markUncertain(report: BugReport, reportKey: string, message: string): BugReport {
    const next: BugReport = {
      ...report,
      state: "uncertain",
      problem: { code: "network_error", message },
      updatedAt: this.now(),
    };
    return this.deps.store.put({ report: next, reportKey });
  }

  private markFailed(
    report: BugReport,
    reportKey: string,
    code: ReportProblemCode,
    message: string,
    retryAt?: number,
  ): BugReport {
    const next: BugReport = {
      ...report,
      state: "failed",
      problem: { code, message, ...(retryAt ? { retryAt } : {}) },
      updatedAt: this.now(),
    };
    return this.deps.store.put({ report: next, reportKey });
  }
}
