import { create, type StoreApi, type UseBoundStore } from "zustand";
import {
  buildManualGitHubIssueUrl,
  computeApprovalHash,
  lintIssue,
  renderIssue,
  type BugArea,
  type BugReport,
  type BugReportEdit,
  type BugReportsApi,
  type CaptureRect,
  type IssuePreview,
  type RelatedIssue,
} from "../../shared/bug-report";
import { clampMarkBox, type VisualMark } from "../../shared/mark";

export type CoverMark = Extract<VisualMark, { kind: "cover" }>;
export type CircleMark = Extract<VisualMark, { kind: "circle" }>;

const MIN_COVER_SIZE = 0.03;

export function isCoverLocked(mark: VisualMark): boolean {
  return mark.kind === "cover" && (Boolean(mark.locked) || mark.why === "locked");
}

export function liftCoverMark(
  marks: readonly VisualMark[],
  index: number,
): { marks: VisualMark[]; lifted: CoverMark | null; refusedLocked: boolean } {
  const target = marks[index];
  if (!target || target.kind !== "cover") {
    return { marks: [...marks], lifted: null, refusedLocked: false };
  }
  if (isCoverLocked(target)) {
    return { marks: [...marks], lifted: null, refusedLocked: true };
  }
  return {
    marks: marks.filter((_, i) => i !== index),
    lifted: target,
    refusedLocked: false,
  };
}

export function moveCoverMark(
  marks: readonly VisualMark[],
  index: number,
  dx: number,
  dy: number,
): VisualMark[] {
  const target = marks[index];
  if (!target || target.kind !== "cover" || isCoverLocked(target)) return [...marks];
  const x = Math.max(0, Math.min(1 - target.box.w, target.box.x + dx));
  const y = Math.max(0, Math.min(1 - target.box.h, target.box.y + dy));
  const box = clampMarkBox({ ...target.box, x, y });
  return marks.map((m, i) => (i === index ? { ...target, box } : m));
}

export function resizeCoverMark(
  marks: readonly VisualMark[],
  index: number,
  dw: number,
  dh: number,
): VisualMark[] {
  const target = marks[index];
  if (!target || target.kind !== "cover" || isCoverLocked(target)) return [...marks];
  const w = Math.max(MIN_COVER_SIZE, Math.min(1 - target.box.x, target.box.w + dw));
  const h = Math.max(MIN_COVER_SIZE, Math.min(1 - target.box.y, target.box.h + dh));
  const box = clampMarkBox({ ...target.box, w, h });
  return marks.map((m, i) => (i === index ? { ...target, box } : m));
}

export interface ReceiptDescriptor {
  state: "filed" | "uncertain" | "failed";
  chipTone: "ok" | "warn" | "err";
  chipLabel: string;
  headline: string;
  note?: string;
  canOpen: boolean;
  canCopyLink: boolean;
  canRemovePicture: boolean;
  canTryAgain: boolean;
  canOpenInGitHub: boolean;
}

/**
 * Pure receipt state -> copy & allowed-actions projection.
 * Guarantees `uncertain` NEVER offers a retry button.
 */
export function describeBugReportReceipt(report: BugReport): ReceiptDescriptor {
  if (report.state === "filed") {
    const num = report.receipt?.number;
    return {
      state: "filed",
      chipTone: "ok",
      chipLabel: "filed",
      headline: num !== undefined ? `Filed as #${num}` : "Filed on GitHub",
      note: report.receipt?.pictureRemoved
        ? "Picture removed from Feynest's host."
        : undefined,
      canOpen: Boolean(report.receipt?.url),
      canCopyLink: Boolean(report.receipt?.url),
      canRemovePicture: Boolean(report.asset && !report.receipt?.pictureRemoved),
      canTryAgain: false,
      canOpenInGitHub: false,
    };
  }

  if (report.state === "uncertain") {
    return {
      state: "uncertain",
      chipTone: "warn",
      chipLabel: "uncertain",
      headline: "We don't know yet if this was posted. Checking with GitHub.",
      note: "No retry is shown here while Feynest reconciles with GitHub, so timeouts never file duplicates.",
      canOpen: false,
      canCopyLink: false,
      canRemovePicture: false,
      canTryAgain: false,
      canOpenInGitHub: false,
    };
  }

  const rawReason =
    report.problem?.message?.trim() || "The request could not be completed";
  const cleanReason = rawReason
    .replace(/\.\s*Your draft is saved\.?$/i, "")
    .replace(/\.$/, "");
  return {
    state: "failed",
    chipTone: "err",
    chipLabel: "failed",
    headline: `Not posted. ${cleanReason}. Your draft is saved.`,
    canOpen: false,
    canCopyLink: false,
    canRemovePicture: false,
    canTryAgain: true,
    canOpenInGitHub: true,
  };
}

export type BugReportBusyAction =
  | "open"
  | "edit"
  | "capture"
  | "marks"
  | "related"
  | "review"
  | "publish"
  | "github"
  | "removePicture"
  | "discard"
  | null;

export interface BugReportsBridge extends BugReportsApi {
  /** Optional menu/command open trigger from main process. */
  onOpenRequested?: (
    listener: (input?: { id?: string; area?: BugArea; failure?: string }) => void,
  ) => () => void;
  /** Optional alternate open listener name. */
  onOpen?: (
    listener: (input?: { id?: string; area?: BugArea; failure?: string }) => void,
  ) => () => void;
  /** Acknowledge Help menu open so main does not fall back to external GitHub after 1.5s. */
  ackOpen?: () => void;
}

const DEFAULT_REPOSITORY = "jshreyansh/feynest";

export function getWindowBugReportsApi(): BugReportsBridge | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as { feynest?: { bugReports?: BugReportsBridge } };
  return win.feynest?.bugReports ?? null;
}

export function openExternalUrl(url: string): void {
  if (typeof window === "undefined") return;
  const win = window as unknown as {
    feynest?: { browser?: { openInDefaultBrowser?: (u: string) => Promise<void> | void } };
  };
  if (win.feynest?.browser?.openInDefaultBrowser) {
    void win.feynest.browser.openInDefaultBrowser(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard may be unavailable in headless tests or restricted contexts.
  }
  return false;
}

function upsertReport(list: BugReport[], item: BugReport): BugReport[] {
  const idx = list.findIndex((r) => r.id === item.id);
  const next = idx >= 0 ? list.map((r, i) => (i === idx ? item : r)) : [item, ...list];
  return [...next].sort((a, b) => b.updatedAt - a.updatedAt);
}

function createLocalDraft(input?: { area?: BugArea; failure?: string }): BugReport {
  const now = Date.now();
  const id = `br_local_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const failure = input?.failure?.trim() ?? "";
  return {
    id,
    rev: 1,
    state: "draft",
    origin: { by: "you" },
    title: failure ? failure.split("\n")[0].slice(0, 120) : "",
    body: failure ? `Observed failure:\n${failure}` : "",
    area: input?.area ?? "other",
    diagnostics: {
      include: true,
      facts: [
        { key: "area", label: "Area", value: input?.area ?? "other" },
        { key: "os", label: "Platform", value: typeof navigator !== "undefined" ? navigator.platform || "macOS" : "macOS" },
      ],
    },
    credit: { mode: "none" },
    createdAt: now,
    updatedAt: now,
  };
}

export interface BugReportState {
  open: boolean;
  capturing: boolean;
  activeId: string | null;
  reports: BugReport[];
  preview: IssuePreview | null;
  capturePreviewUrl: string | null;
  related: RelatedIssue[];
  relatedSearched: boolean;
  busy: boolean;
  busyAction: BugReportBusyAction;
  error: string | null;
  notice: string | null;
  apiUnavailable: boolean;

  openNew: (input?: { area?: BugArea; failure?: string }) => Promise<BugReport | null>;
  openExisting: (id: string) => Promise<BugReport | null>;
  close: () => void;
  startCapture: () => void;
  cancelCapture: () => void;
  syncReports: (reports: BugReport[]) => void;
  refreshList: () => Promise<void>;
  updateDraft: (patch: BugReportEdit) => Promise<BugReport | null>;
  captureWindowArea: (area: CaptureRect, covers: VisualMark[]) => Promise<BugReport | null>;
  updateMarks: (marks: VisualMark[]) => Promise<BugReport | null>;
  removeCapture: () => Promise<BugReport | null>;
  findSimilar: () => Promise<RelatedIssue[]>;
  enterReview: () => Promise<IssuePreview | null>;
  backToDraft: () => Promise<BugReport | null>;
  publish: () => Promise<BugReport | null>;
  openInGitHub: () => Promise<{ copied: boolean; url: string } | null>;
  removePicture: () => Promise<BugReport | null>;
  discard: () => Promise<void>;
  clearError: () => void;
  clearNotice: () => void;
}

export function selectActiveBugReport(state: Pick<BugReportState, "activeId" | "reports">): BugReport | null {
  if (!state.activeId) return null;
  return state.reports.find((r) => r.id === state.activeId) ?? null;
}

export function createBugReportStore(
  injectedApi?: BugReportsApi | null,
): UseBoundStore<StoreApi<BugReportState>> {
  const resolveApi = (): BugReportsApi | null =>
    injectedApi !== undefined ? injectedApi : getWindowBugReportsApi();

  // Serializes rev-sensitive mutations (`edit`, `applyMarks`) so rapid typing never races on `rev`.
  let mutationChain: Promise<unknown> = Promise.resolve();
  const enqueueMutation = <T,>(task: () => Promise<T>): Promise<T> => {
    const run = mutationChain.then(task, task);
    mutationChain = run.catch(() => undefined);
    return run;
  };

  return create<BugReportState>((set, get) => ({
    open: false,
    capturing: false,
    activeId: null,
    reports: [],
    preview: null,
    capturePreviewUrl: null,
    related: [],
    relatedSearched: false,
    busy: false,
    busyAction: null,
    error: null,
    notice: null,
    apiUnavailable: false,

    clearError: () => set({ error: null }),
    clearNotice: () => set({ notice: null }),

    startCapture: () => {
      if (!selectActiveBugReport(get())) return;
      set({ capturing: true, error: null });
    },

    cancelCapture: () => {
      set({ capturing: false });
    },

    syncReports: (reports) => {
      const { activeId, preview } = get();
      const active = activeId ? reports.find((r) => r.id === activeId) ?? null : null;
      // Clear stale preview if active report left reviewed state or revision changed.
      const keepPreview =
        preview &&
        active &&
        active.state === "reviewed" &&
        active.approval?.hash === preview.approvalHash;
      set({
        reports,
        preview: keepPreview ? preview : null,
        capturePreviewUrl: active?.asset ? get().capturePreviewUrl : null,
      });
    },

    refreshList: async () => {
      const api = resolveApi();
      if (!api) return;
      const res = await api.list();
      if (res.ok && res.data) {
        get().syncReports(res.data);
      }
    },

    openNew: async (input) => {
      const api = resolveApi();
      set({
        open: true,
        capturing: false,
        busy: true,
        busyAction: "open",
        error: null,
        notice: null,
        preview: null,
        capturePreviewUrl: null,
        related: [],
        relatedSearched: false,
        apiUnavailable: !api,
      });

      if (!api) {
        const draft = createLocalDraft(input);
        set((s) => ({
          reports: upsertReport(s.reports, draft),
          activeId: draft.id,
          busy: false,
          busyAction: null,
        }));
        return draft;
      }

      try {
        const res = await api.open(input);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            error: res.error?.message ?? "Could not open a new bug report draft.",
          });
          return null;
        }
        const report = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, report),
          activeId: report.id,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return report;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          error: err instanceof Error ? err.message : "Could not open a new bug report draft.",
        });
        return null;
      }
    },

    openExisting: async (id) => {
      const api = resolveApi();
      set({
        open: true,
        capturing: false,
        activeId: id,
        error: null,
        notice: null,
        preview: null,
        related: [],
        relatedSearched: false,
        apiUnavailable: !api,
      });

      if (api) {
        set({ busy: true, busyAction: "open" });
        try {
          const res = await api.list();
          if (res.ok && res.data) {
            set({ reports: res.data });
          }
        } catch (err) {
          set({
            error: err instanceof Error ? err.message : "Could not load saved bug reports.",
          });
        } finally {
          set({ busy: false, busyAction: null });
        }
      }

      const found = get().reports.find((r) => r.id === id) ?? null;
      if (!found) {
        set({ error: "Bug report draft not found." });
        return null;
      }
      if (!found.asset) {
        set({ capturePreviewUrl: null });
      }
      if (found.state === "reviewed" && api) {
        // Re-hydrate exact-bytes preview for a previously reviewed report.
        await get().enterReview();
      }
      return selectActiveBugReport(get());
    },

    close: () => {
      set({ open: false, capturing: false, error: null, notice: null });
    },

    updateDraft: (patch) =>
      enqueueMutation(async () => {
        const cur = selectActiveBugReport(get());
        if (!cur) return null;

        // Invariant: any edit immediately clears review/preview state.
        set({ preview: null, error: null, notice: null });

        const api = resolveApi();
        if (!api) {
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
          set((s) => ({
            reports: upsertReport(s.reports, next),
            preview: null,
          }));
          return next;
        }

        try {
          const res = await api.edit(cur.id, cur.rev, patch);
          if (!res.ok || !res.data) {
            set({ error: res.error?.message ?? "Could not save draft changes." });
            return null;
          }
          const next = res.data;
          set((s) => ({
            reports: upsertReport(s.reports, next),
            preview: null,
            error: null,
          }));
          return next;
        } catch (err) {
          set({
            error: err instanceof Error ? err.message : "Could not save draft changes.",
          });
          return null;
        }
      }),

    captureWindowArea: async (area, covers) => {
      const cur = selectActiveBugReport(get());
      if (!cur) return null;
      const api = resolveApi();
      if (!api) {
        set({
          capturing: false,
          error: "Screenshot capture requires the Feynest desktop service.",
        });
        return null;
      }

      set({ busy: true, busyAction: "capture", error: null, notice: null });
      try {
        const res = await api.capture(cur.id, area, covers);
        if (!res.ok || !res.data) {
          set({
            capturing: false,
            busy: false,
            busyAction: null,
            error: res.error?.message ?? "Could not capture screenshot.",
          });
          return null;
        }
        const { report, previewDataUrl } = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, report),
          capturePreviewUrl: previewDataUrl,
          preview: null,
          capturing: false,
          open: true,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return report;
      } catch (err) {
        set({
          capturing: false,
          busy: false,
          busyAction: null,
          error: err instanceof Error ? err.message : "Could not capture screenshot.",
        });
        return null;
      }
    },

    updateMarks: (marks) =>
      enqueueMutation(async () => {
        const cur = selectActiveBugReport(get());
        if (!cur) return null;
        const api = resolveApi();
        if (!api) {
          const next: BugReport = {
            ...cur,
            rev: cur.rev + 1,
            state: "draft",
            approval: undefined,
            marks,
            updatedAt: Date.now(),
          };
          set((s) => ({
            reports: upsertReport(s.reports, next),
            preview: null,
          }));
          return next;
        }

        set({ busy: true, busyAction: "marks", error: null, preview: null });
        try {
          const res = await api.applyMarks(cur.id, cur.rev, marks);
          if (!res.ok || !res.data) {
            set({
              busy: false,
              busyAction: null,
              error: res.error?.message ?? "Could not update screenshot covers.",
            });
            return null;
          }
          const { report, previewDataUrl } = res.data;
          set((s) => ({
            reports: upsertReport(s.reports, report),
            capturePreviewUrl: previewDataUrl,
            preview: null,
            busy: false,
            busyAction: null,
            error: null,
          }));
          return report;
        } catch (err) {
          set({
            busy: false,
            busyAction: null,
            error: err instanceof Error ? err.message : "Could not update screenshot covers.",
          });
          return null;
        }
      }),

    removeCapture: async () => {
      const cur = selectActiveBugReport(get());
      if (!cur) return null;
      const api = resolveApi();
      if (!api) {
        const next: BugReport = {
          ...cur,
          rev: cur.rev + 1,
          state: "draft",
          approval: undefined,
          asset: undefined,
          marks: undefined,
          updatedAt: Date.now(),
        };
        set((s) => ({
          reports: upsertReport(s.reports, next),
          capturePreviewUrl: null,
          preview: null,
        }));
        return next;
      }

      set({ busy: true, busyAction: "capture", error: null });
      try {
        const res = await api.removeCapture(cur.id);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            error: res.error?.message ?? "Could not remove picture.",
          });
          return null;
        }
        const next = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, next),
          capturePreviewUrl: null,
          preview: null,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return next;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          error: err instanceof Error ? err.message : "Could not remove picture.",
        });
        return null;
      }
    },

    findSimilar: async () => {
      const cur = selectActiveBugReport(get());
      if (!cur) return [];
      const api = resolveApi();
      if (!api) {
        set({
          related: [],
          relatedSearched: true,
          error: "Similar report search is unavailable without the desktop service.",
        });
        return [];
      }

      set({ busy: true, busyAction: "related", error: null });
      try {
        const res = await api.related(cur.id);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            relatedSearched: true,
            error: res.error?.message ?? "Could not search similar reports.",
          });
          return [];
        }
        set({
          related: res.data,
          relatedSearched: true,
          busy: false,
          busyAction: null,
          error: null,
        });
        return res.data;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          relatedSearched: true,
          error: err instanceof Error ? err.message : "Could not search similar reports.",
        });
        return [];
      }
    },

    enterReview: async () => {
      // Wait for any in-flight draft edits to settle before locking bytes for review.
      await mutationChain;
      const cur = selectActiveBugReport(get());
      if (!cur) return null;
      const api = resolveApi();

      set({ busy: true, busyAction: "review", error: null, notice: null });

      if (!api) {
        const rendered = renderIssue(cur);
        const violations = lintIssue({
          reportId: cur.id,
          title: rendered.title,
          body: rendered.body,
          allowedImageUrl: null,
          verifiedCreditHandle: cur.credit.mode === "verified" ? cur.credit.handle : null,
        });
        if (violations.length > 0) {
          set({ busy: false, busyAction: null, error: violations[0].reason, preview: null });
          return null;
        }
        const approvalHash = await computeApprovalHash({
          reportId: cur.id,
          title: rendered.title,
          body: rendered.body,
          labels: rendered.labels,
          assetSha256: cur.asset?.sha256 ?? null,
        });
        const reviewedReport: BugReport = {
          ...cur,
          state: "reviewed",
          approval: { rev: cur.rev, hash: approvalHash, at: Date.now() },
          updatedAt: Date.now(),
        };
        const preview: IssuePreview = {
          report: reviewedReport,
          repository: DEFAULT_REPOSITORY,
          title: rendered.title,
          body: rendered.body,
          labels: rendered.labels,
          approvalHash,
        };
        set((s) => ({
          reports: upsertReport(s.reports, reviewedReport),
          preview,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return preview;
      }

      try {
        const res = await api.review(cur.id, cur.rev);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            preview: null,
            error: res.error?.message ?? "Report failed validation. Fix the draft and try again.",
          });
          return null;
        }
        const preview = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, preview.report),
          preview,
          capturePreviewUrl: preview.previewDataUrl ?? s.capturePreviewUrl,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return preview;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          preview: null,
          error: err instanceof Error ? err.message : "Could not prepare review preview.",
        });
        return null;
      }
    },

    backToDraft: () =>
      enqueueMutation(async () => {
        const cur = selectActiveBugReport(get());
        set({ preview: null, error: null, notice: null });
        if (!cur) return null;
        if (cur.state === "draft") return cur;
        if (cur.state === "filed" || cur.state === "uncertain" || cur.state === "publishing") {
          return cur;
        }

        const api = resolveApi();
        if (!api) {
          const next: BugReport = {
            ...cur,
            rev: cur.rev + 1,
            state: "draft",
            approval: undefined,
            problem: undefined,
            updatedAt: Date.now(),
          };
          set((s) => ({ reports: upsertReport(s.reports, next), preview: null }));
          return next;
        }

        try {
          const res = await api.edit(cur.id, cur.rev, {});
          if (res.ok && res.data) {
            const next = res.data;
            set((s) => ({ reports: upsertReport(s.reports, next), preview: null }));
            return next;
          }
          set({ error: res.error?.message ?? "Could not return to draft." });
          return null;
        } catch (err) {
          set({ error: err instanceof Error ? err.message : "Could not return to draft." });
          return null;
        }
      }),

    publish: async () => {
      const cur = selectActiveBugReport(get());
      const { preview } = get();
      if (!cur) return null;
      if (cur.state !== "reviewed" || !preview || cur.approval?.hash !== preview.approvalHash) {
        set({ error: "Review the latest draft before posting." });
        return null;
      }

      const api = resolveApi();
      if (!api) {
        set({ error: "Direct posting is unavailable. Use Open in GitHub instead." });
        return null;
      }

      set({ busy: true, busyAction: "publish", error: null, notice: null });
      try {
        const res = await api.publish(cur.id, preview.approvalHash);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            error: res.error?.message ?? "Could not post report to GitHub.",
          });
          return null;
        }
        const next = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, next),
          preview: null,
          busy: false,
          busyAction: null,
          error: null,
        }));
        return next;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          error: err instanceof Error ? err.message : "Could not post report to GitHub.",
        });
        return null;
      }
    },

    openInGitHub: async () => {
      await mutationChain;
      const cur = selectActiveBugReport(get());
      if (!cur) return null;
      const api = resolveApi();

      set({ busy: true, busyAction: "github", error: null, notice: null });

      // Prefer exact approved bytes via main process when available.
      if (api) {
        try {
          let approvalHash = get().preview?.approvalHash ?? cur.approval?.hash;
          if (!approvalHash && cur.title.trim() && cur.body.trim()) {
            const revRes = await api.review(cur.id, cur.rev);
            if (revRes.ok && revRes.data) {
              approvalHash = revRes.data.approvalHash;
              set((s) => ({
                reports: upsertReport(s.reports, revRes.data!.report),
                preview: revRes.data!,
              }));
            }
          }
          if (approvalHash) {
            const res = await api.openInGitHub(cur.id, approvalHash);
            if (res.ok && res.data) {
              if (res.data.copied) {
                const rendered = renderIssue(selectActiveBugReport(get()) ?? cur);
                await copyTextToClipboard(rendered.body);
              }
              if (injectedApi === undefined && res.data.url) {
                openExternalUrl(res.data.url);
              }
              set({
                busy: false,
                busyAction: null,
                notice: res.data.copied ? "Copied. Paste it into the description." : null,
              });
              return res.data;
            }
          }
        } catch {
          // Fall through to local manual GitHub URL builder so the escape hatch always works.
        }
      }

      // Graceful local fallback without silent truncation.
      const latest = selectActiveBugReport(get()) ?? cur;
      const rendered = renderIssue(latest);
      const { url, bodyIncludedInUrl } = buildManualGitHubIssueUrl({
        repository: get().preview?.repository ?? DEFAULT_REPOSITORY,
        title: rendered.title,
        body: rendered.body,
        labels: rendered.labels,
      });
      const copied = !bodyIncludedInUrl;
      if (copied) {
        await copyTextToClipboard(rendered.body);
      }
      if (injectedApi === undefined) {
        openExternalUrl(url);
      }
      set({
        busy: false,
        busyAction: null,
        notice: copied ? "Copied. Paste it into the description." : null,
      });
      return { copied, url };
    },

    removePicture: async () => {
      const cur = selectActiveBugReport(get());
      if (!cur || !cur.receipt) return null;
      const api = resolveApi();
      if (!api) {
        set({ error: "Cannot remove a hosted picture without the desktop service." });
        return null;
      }

      set({ busy: true, busyAction: "removePicture", error: null, notice: null });
      try {
        const res = await api.removePicture(cur.id);
        if (!res.ok || !res.data) {
          set({
            busy: false,
            busyAction: null,
            error: res.error?.message ?? "Could not remove picture.",
          });
          return null;
        }
        const next = res.data;
        set((s) => ({
          reports: upsertReport(s.reports, next),
          capturePreviewUrl: null,
          busy: false,
          busyAction: null,
          notice: "Picture removed from Feynest's host.",
        }));
        return next;
      } catch (err) {
        set({
          busy: false,
          busyAction: null,
          error: err instanceof Error ? err.message : "Could not remove picture.",
        });
        return null;
      }
    },

    discard: async () => {
      const cur = selectActiveBugReport(get());
      if (!cur) {
        set({ open: false, capturing: false });
        return;
      }
      const api = resolveApi();
      set({ busy: true, busyAction: "discard", error: null });
      try {
        if (api) {
          await api.discard(cur.id);
        }
      } finally {
        set((s) => ({
          reports: s.reports.filter((r) => r.id !== cur.id),
          activeId: null,
          open: false,
          capturing: false,
          preview: null,
          capturePreviewUrl: null,
          related: [],
          relatedSearched: false,
          busy: false,
          busyAction: null,
          error: null,
          notice: null,
        }));
      }
    },
  }));
}

export const useBugReportStore = createBugReportStore();
