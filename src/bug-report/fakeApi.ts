/**
 * In-memory fake implementation of `BugReportsApi` for unit tests and UI development
 * against the frozen Track 0 contract (`shared/bug-report.ts`).
 */

import {
  buildManualGitHubIssueUrl,
  computeApprovalHash,
  lintIssue,
  renderIssue,
  type BugArea,
  type BugReport,
  type BugReportEdit,
  type BugReportResult,
  type BugReportsApi,
  type CapturePreview,
  type CaptureRect,
  type IssuePreview,
  type RelatedIssue,
} from "../../shared/bug-report";
import type { VisualMark } from "../../shared/mark";

const SAMPLE_PNG_1X1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export function createFakeBugReportsApi(opts?: {
  repository?: string;
  simulateOutcome?: "filed" | "uncertain" | "failed";
  relatedIssues?: RelatedIssue[];
}): BugReportsApi {
  const repository = opts?.repository ?? "jshreyansh/feynest";
  const reports = new Map<string, BugReport>();
  const listeners = new Set<(all: BugReport[]) => void>();
  let seq = 1;

  const emit = () => {
    const snap = [...reports.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const fn of listeners) fn(snap);
  };

  return {
    async open(input): Promise<BugReportResult<BugReport>> {
      const id = `br_fake_${seq++}`;
      const now = Date.now();
      const report: BugReport = {
        id,
        rev: 1,
        state: "draft",
        origin: { by: "you" },
        title: input?.failure ? input.failure.slice(0, 120) : "",
        body: input?.failure ? `Observed failure: ${input.failure}` : "",
        area: (input?.area ?? "other") as BugArea,
        diagnostics: {
          include: true,
          facts: [
            { key: "version", label: "Version", value: "0.67.0" },
            { key: "os", label: "macOS", value: "15.2 (arm64)" },
            { key: "area", label: "Area", value: input?.area ?? "other" },
          ],
        },
        credit: { mode: "none" },
        createdAt: now,
        updatedAt: now,
      };
      reports.set(id, report);
      emit();
      return { ok: true, data: report };
    },

    async list(): Promise<BugReportResult<BugReport[]>> {
      return { ok: true, data: [...reports.values()].sort((a, b) => b.updatedAt - a.updatedAt) };
    },

    async edit(id: string, rev: number, patch: BugReportEdit): Promise<BugReportResult<BugReport>> {
      const cur = reports.get(id);
      if (!cur) return { ok: false, error: { code: "unknown", message: "Report not found." } };
      if (cur.rev !== rev) return { ok: false, error: { code: "approval_stale", message: "Draft changed." } };
      const next: BugReport = {
        ...cur,
        rev: cur.rev + 1,
        state: "draft",
        approval: undefined,
        problem: undefined,
        title: patch.title ?? cur.title,
        body: patch.body ?? cur.body,
        area: patch.area ?? cur.area,
        diagnostics: {
          ...cur.diagnostics,
          include: patch.includeDiagnostics ?? cur.diagnostics.include,
        },
        credit: patch.credit ?? cur.credit,
        updatedAt: Date.now(),
      };
      reports.set(id, next);
      emit();
      return { ok: true, data: next };
    },

    async capture(id: string, _area: CaptureRect, covers: VisualMark[]): Promise<BugReportResult<CapturePreview>> {
      const cur = reports.get(id);
      if (!cur) return { ok: false, error: { code: "unknown", message: "Report not found." } };
      const next: BugReport = {
        ...cur,
        rev: cur.rev + 1,
        state: "draft",
        approval: undefined,
        marks: covers,
        asset: {
          id: `ra_fake_${seq++}`,
          sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          bytes: 1204,
          width: 1200,
          height: 760,
        },
        updatedAt: Date.now(),
      };
      reports.set(id, next);
      emit();
      return { ok: true, data: { report: next, previewDataUrl: SAMPLE_PNG_1X1, marks: covers } };
    },

    async applyMarks(id: string, rev: number, marks: VisualMark[]): Promise<BugReportResult<CapturePreview>> {
      const cur = reports.get(id);
      if (!cur || cur.rev !== rev) return { ok: false, error: { code: "approval_stale", message: "Draft changed." } };
      const next: BugReport = { ...cur, rev: cur.rev + 1, state: "draft", approval: undefined, marks, updatedAt: Date.now() };
      reports.set(id, next);
      emit();
      return { ok: true, data: { report: next, previewDataUrl: SAMPLE_PNG_1X1, marks } };
    },

    async removeCapture(id: string): Promise<BugReportResult<BugReport>> {
      const cur = reports.get(id);
      if (!cur) return { ok: false, error: { code: "unknown", message: "Report not found." } };
      const next: BugReport = { ...cur, rev: cur.rev + 1, state: "draft", approval: undefined, asset: undefined, marks: undefined, updatedAt: Date.now() };
      reports.set(id, next);
      emit();
      return { ok: true, data: next };
    },

    async related(_id: string): Promise<BugReportResult<RelatedIssue[]>> {
      return { ok: true, data: opts?.relatedIssues ?? [] };
    },

    async review(id: string, rev: number): Promise<BugReportResult<IssuePreview>> {
      const cur = reports.get(id);
      if (!cur || cur.rev !== rev) return { ok: false, error: { code: "approval_stale", message: "Draft changed." } };
      const rendered = renderIssue(cur);
      const allowedImageUrl = cur.asset ? (cur.asset.publicUrl ?? `https://artifacts.feynest.si/report-assets/${cur.asset.id}.png`) : null;
      const violations = lintIssue({
        reportId: cur.id,
        title: rendered.title,
        body: rendered.body,
        allowedImageUrl,
        verifiedCreditHandle: cur.credit.mode === "verified" ? cur.credit.handle : null,
      });
      if (violations.length > 0) {
        return { ok: false, error: { code: "lint_failed", message: violations[0].reason } };
      }
      const hash = await computeApprovalHash({
        reportId: cur.id,
        title: rendered.title,
        body: rendered.body,
        labels: rendered.labels,
        assetSha256: cur.asset?.sha256 ?? null,
      });
      const next: BugReport = {
        ...cur,
        state: "reviewed",
        approval: { rev: cur.rev, hash, at: Date.now() },
        updatedAt: Date.now(),
      };
      reports.set(id, next);
      emit();
      return {
        ok: true,
        data: {
          report: next,
          repository,
          title: rendered.title,
          body: rendered.body,
          labels: rendered.labels,
          approvalHash: hash,
          ...(cur.asset ? { previewDataUrl: SAMPLE_PNG_1X1 } : {}),
        },
      };
    },

    async publish(id: string, approvalHash: string): Promise<BugReportResult<BugReport>> {
      const cur = reports.get(id);
      if (!cur || cur.state !== "reviewed" || cur.approval?.hash !== approvalHash) {
        return { ok: false, error: { code: "approval_stale", message: "Review the latest draft before posting." } };
      }
      const outcome = opts?.simulateOutcome ?? "filed";
      let next: BugReport;
      if (outcome === "filed") {
        const num = 800 + seq++;
        next = {
          ...cur,
          state: "filed",
          receipt: { number: num, url: `https://github.com/${repository}/issues/${num}` },
          updatedAt: Date.now(),
        };
      } else if (outcome === "uncertain") {
        next = {
          ...cur,
          state: "uncertain",
          problem: { code: "network_error", message: "We don't know yet if this was posted. Checking with GitHub." },
          updatedAt: Date.now(),
        };
      } else {
        next = {
          ...cur,
          state: "failed",
          problem: { code: "rate_limited", message: "Rate limit reached. Your draft is saved." },
          updatedAt: Date.now(),
        };
      }
      reports.set(id, next);
      emit();
      return { ok: true, data: next };
    },

    async openInGitHub(id: string, approvalHash: string): Promise<BugReportResult<{ copied: boolean; url: string }>> {
      const cur = reports.get(id);
      if (!cur || cur.approval?.hash !== approvalHash) {
        return { ok: false, error: { code: "approval_stale", message: "Review the draft first." } };
      }
      const rendered = renderIssue(cur);
      const { url, bodyIncludedInUrl } = buildManualGitHubIssueUrl({
        repository,
        title: rendered.title,
        body: rendered.body,
        labels: rendered.labels,
      });
      return { ok: true, data: { copied: !bodyIncludedInUrl, url } };
    },

    async removePicture(id: string): Promise<BugReportResult<BugReport>> {
      const cur = reports.get(id);
      if (!cur || !cur.receipt) return { ok: false, error: { code: "unknown", message: "Not filed." } };
      const next: BugReport = {
        ...cur,
        asset: undefined,
        receipt: { ...cur.receipt, pictureRemoved: true },
        updatedAt: Date.now(),
      };
      reports.set(id, next);
      emit();
      return { ok: true, data: next };
    },

    async discard(id: string): Promise<BugReportResult<void>> {
      reports.delete(id);
      emit();
      return { ok: true };
    },

    onChanged(listener: (all: BugReport[]) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
