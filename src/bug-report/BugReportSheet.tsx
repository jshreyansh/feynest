import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bug,
  ChevronLeft,
  Circle,
  Crop,
  ExternalLink,
  EyeOff,
  Search,
  Trash2,
} from "lucide-react";
import {
  BUG_AREAS,
  BUG_REPORT_LIMITS,
  type BugArea,
  type BugCredit,
} from "../../shared/bug-report";
import {
  Button,
  Dropdown,
  Field,
  Modal,
  StatusChip,
  Switch,
  TextArea,
  TextInput,
  type DropdownOption,
} from "../components/ui/parts";
import {
  BugReportAreaPicker,
  BugReportCaptureEditor,
} from "./BugReportCaptureEditor";
import { BugReportReceipt } from "./BugReportReceipt";
import {
  openExternalUrl,
  selectActiveBugReport,
  useBugReportStore,
} from "./bugReportStore";
import "./bugReport.css";

const AREA_LABELS: Record<BugArea, string> = {
  canvas: "Canvas",
  grid: "Grid",
  chat: "Chat",
  terminal: "Terminal",
  browser: "Browser",
  changes: "Changes",
  memory: "Memory",
  tasks: "Tasks",
  phone: "Phone",
  account: "Account",
  other: "Other",
};

const AREA_OPTIONS: readonly DropdownOption<BugArea>[] = BUG_AREAS.map((area) => ({
  value: area,
  label: AREA_LABELS[area],
}));

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BugReportSheet() {
  const open = useBugReportStore((s) => s.open);
  const capturing = useBugReportStore((s) => s.capturing);
  const activeId = useBugReportStore((s) => s.activeId);
  const reports = useBugReportStore((s) => s.reports);
  const preview = useBugReportStore((s) => s.preview);
  const capturePreviewUrl = useBugReportStore((s) => s.capturePreviewUrl);
  const related = useBugReportStore((s) => s.related);
  const relatedSearched = useBugReportStore((s) => s.relatedSearched);
  const busy = useBugReportStore((s) => s.busy);
  const busyAction = useBugReportStore((s) => s.busyAction);
  const error = useBugReportStore((s) => s.error);
  const notice = useBugReportStore((s) => s.notice);
  const apiUnavailable = useBugReportStore((s) => s.apiUnavailable);

  const close = useBugReportStore((s) => s.close);
  const startCapture = useBugReportStore((s) => s.startCapture);
  const cancelCapture = useBugReportStore((s) => s.cancelCapture);
  const captureWindowArea = useBugReportStore((s) => s.captureWindowArea);
  const updateDraft = useBugReportStore((s) => s.updateDraft);
  const updateMarks = useBugReportStore((s) => s.updateMarks);
  const removeCapture = useBugReportStore((s) => s.removeCapture);
  const findSimilar = useBugReportStore((s) => s.findSimilar);
  const enterReview = useBugReportStore((s) => s.enterReview);
  const backToDraft = useBugReportStore((s) => s.backToDraft);
  const publish = useBugReportStore((s) => s.publish);
  const openInGitHub = useBugReportStore((s) => s.openInGitHub);
  const removePicture = useBugReportStore((s) => s.removePicture);

  const report = useMemo(
    () => selectActiveBugReport({ activeId, reports }),
    [activeId, reports],
  );

  // Local text mirrors keep cursor position rock-solid during async IPC edits.
  const [titleText, setTitleText] = useState("");
  const [bodyText, setBodyText] = useState("");
  const [creditHandle, setCreditHandle] = useState("");
  const lastSentRef = useRef<{ id: string | null; title: string; body: string; handle: string }>({
    id: null,
    title: "",
    body: "",
    handle: "",
  });

  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!report) {
      setTitleText("");
      setBodyText("");
      setCreditHandle("");
      lastSentRef.current = { id: null, title: "", body: "", handle: "" };
      return;
    }
    const reportHandle = report.credit.mode === "none" ? "" : report.credit.handle;
    const switched = lastSentRef.current.id !== report.id;
    if (switched || report.title !== lastSentRef.current.title) {
      setTitleText(report.title);
      lastSentRef.current.title = report.title;
    }
    if (switched || report.body !== lastSentRef.current.body) {
      setBodyText(report.body);
      lastSentRef.current.body = report.body;
    }
    if (switched || reportHandle !== lastSentRef.current.handle) {
      setCreditHandle(reportHandle);
      lastSentRef.current.handle = reportHandle;
    }
    lastSentRef.current.id = report.id;
  }, [report]);

  const [editorMode, setEditorMode] = useState<"covers" | "circle">("covers");
  const [scrolledToEnd, setScrolledToEnd] = useState(false);
  const reviewBodyRef = useRef<HTMLPreElement>(null);

  const isReviewMode = Boolean(report && report.state === "reviewed" && preview);
  const isReceiptMode = Boolean(
    report && (report.state === "filed" || report.state === "uncertain" || report.state === "failed"),
  );
  const isPublishing = report?.state === "publishing" || busyAction === "publish";

  // Review scroll gate: enable "Post to GitHub" immediately if content fits, or once scrolled to the bottom.
  const checkReviewScroll = useCallback(() => {
    const el = reviewBodyRef.current;
    if (!el) return;
    const overflows = el.scrollHeight - el.clientHeight > 4;
    if (!overflows || el.scrollTop + el.clientHeight >= el.scrollHeight - 8) {
      setScrolledToEnd(true);
    }
  }, []);

  useEffect(() => {
    setScrolledToEnd(false);
    if (!isReviewMode) return;
    const frame = window.requestAnimationFrame(checkReviewScroll);
    const el = reviewBodyRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return () => window.cancelAnimationFrame(frame);
    }
    const ro = new ResizeObserver(checkReviewScroll);
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [isReviewMode, preview?.approvalHash, checkReviewScroll]);

  // Open ready to type: the dialog itself would start on its close button.
  const reportId = report?.id ?? null;
  useEffect(() => {
    if (!open || capturing || !reportId) return;
    const timer = window.setTimeout(() => titleInputRef.current?.focus({ preventScroll: true }), 0);
    return () => window.clearTimeout(timer);
  }, [open, capturing, reportId]);

  if (!open) return null;

  // Hide the sheet while the full-window area picker is active.
  if (capturing) {
    return (
      <BugReportAreaPicker
        onDone={(picked) => {
          if (!picked) {
            cancelCapture();
            return;
          }
          void captureWindowArea(picked.area, picked.covers);
        }}
      />
    );
  }

  const repository = preview?.repository ?? "jshreyansh/feynest";
  const creditEnabled = report ? report.credit.mode !== "none" : false;
  const canReview = Boolean(
    report &&
      titleText.trim().length > 0 &&
      bodyText.trim().length > 0 &&
      !busy,
  );
  const factsSummary = report
    ? report.diagnostics.facts.map((f) => f.label).join(", ") || "Version, macOS, area"
    : "Version, macOS, area";

  const handleTitleChange = (val: string) => {
    const clamped = val.slice(0, BUG_REPORT_LIMITS.titleMax);
    setTitleText(clamped);
    lastSentRef.current.title = clamped;
    void updateDraft({ title: clamped });
  };

  const handleBodyChange = (val: string) => {
    const clamped = val.slice(0, BUG_REPORT_LIMITS.bodyMax);
    setBodyText(clamped);
    lastSentRef.current.body = clamped;
    void updateDraft({ body: clamped });
  };

  const handleCreditToggle = (enabled: boolean) => {
    const nextCredit: BugCredit = enabled
      ? { mode: "self", handle: creditHandle.trim().replace(/^@/, "") }
      : { mode: "none" };
    void updateDraft({ credit: nextCredit });
  };

  const handleCreditHandleChange = (val: string) => {
    const cleaned = val.replace(/^@+/, "");
    setCreditHandle(cleaned);
    lastSentRef.current.handle = cleaned;
    const mode =
      report?.credit.mode === "verified" && report.credit.handle === cleaned
        ? "verified"
        : "self";
    void updateDraft({ credit: { mode, handle: cleaned } });
  };

  const footer = (() => {
    if (!report) {
      return (
        <div className="tc-br-footer">
          <div className="tc-br-footer-right">
            <Button tone="neutral" size="sm" onClick={close}>
              Close
            </Button>
          </div>
        </div>
      );
    }

    if (isReceiptMode) {
      return (
        <div className="tc-br-footer">
          <div className="tc-br-footer-right">
            <Button tone="neutral" size="sm" disabled={busy} onClick={close}>
              Done
            </Button>
          </div>
        </div>
      );
    }

    if (isReviewMode) {
      return (
        <div className="tc-br-footer">
          <Button
            tone="quiet"
            size="sm"
            disabled={busy}
            busy={busyAction === "github"}
            leading={<ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />}
            onClick={() => void openInGitHub()}
          >
            Open in GitHub instead
          </Button>
          <div className="tc-br-footer-right">
            {!scrolledToEnd && (
              <span className="tc-br-scroll-hint">Read to the end to post</span>
            )}
            <Button
              tone="neutral"
              size="sm"
              disabled={busy}
              leading={<ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => void backToDraft()}
            >
              Back to edit
            </Button>
            <Button
              tone="primary"
              size="sm"
              disabled={!scrolledToEnd || apiUnavailable || busy}
              busy={isPublishing}
              onClick={() => void publish()}
            >
              Post to GitHub
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div className="tc-br-footer">
        <Button
          tone="quiet"
          size="sm"
          disabled={busy}
          busy={busyAction === "github"}
          leading={<ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />}
          onClick={() => void openInGitHub()}
        >
          Open in GitHub instead
        </Button>
        <div className="tc-br-footer-right">
          <Button tone="quiet" size="sm" disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            tone="primary"
            size="sm"
            disabled={!canReview}
            busy={busyAction === "review"}
            onClick={() => void enterReview()}
          >
            Review before posting
          </Button>
        </div>
      </div>
    );
  })();

  return (
    <Modal
      open={open}
      onClose={close}
      busy={isPublishing}
      width="min(640px, 94vw)"
      ariaLabel="Report a problem"
      className="tc-pane tc-br-modal"
      bodyClassName="tc-br-body"
      title={
        <span className="inline-flex items-center gap-2">
          <Bug size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>Report a problem</span>
        </span>
      }
      footer={footer}
    >
      {/* Always-visible public repository & bot disclosure */}
      <div className="tc-br-disclosure">
        <StatusChip tone="warn">{`Public on ${repository}`}</StatusChip>
        <span className="tc-br-disclosure-meta">
          Posts as feynest-bot
          {report?.state === "draft" ? " · Nothing leaves this Mac yet" : ""}
        </span>
      </div>

      {apiUnavailable && (
        <div className="tc-br-banner tc-br-banner-warn" role="status">
          <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>
            Feynest can’t post reports right now. Write it here, then choose{" "}
            <strong>Open in GitHub instead</strong>.
          </span>
        </div>
      )}

      {error && (
        <div className="tc-br-banner tc-br-banner-err" role="alert">
          <AlertTriangle size={14} strokeWidth={1.75} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="tc-br-banner tc-br-banner-info" role="status">
          <span>{notice}</span>
        </div>
      )}

      {!report && (
        <div className="tc-br-disclosure-meta">Preparing draft…</div>
      )}

      {/* RECEIPT MODE */}
      {report && isReceiptMode && (
        <BugReportReceipt
          report={report}
          busy={busy}
          onRemovePicture={() => removePicture()}
          onTryAgain={() => void backToDraft()}
          onOpenInGitHub={() => void openInGitHub()}
        />
      )}

      {/* PUBLISHING MODE */}
      {report && report.state === "publishing" && (
        <div className="tc-br-well" role="status" aria-live="polite">
          <div className="tc-br-toggle-title">Posting to GitHub…</div>
          <div className="tc-br-toggle-sub">
            Waiting for GitHub to confirm.
          </div>
        </div>
      )}

      {/* REVIEW MODE (exact bytes preview) */}
      {report && isReviewMode && preview && (
        <div className="tc-br-section">
          <div className="tc-br-review-head">
            <h3 className="tc-br-section-title">Exactly what will be posted</h3>
            <span className="tc-br-disclosure-meta" title={`SHA-256 ${preview.approvalHash}`}>
              Locked to this version{" "}
              <span className="tc-br-hash">{preview.approvalHash.slice(0, 12)}</span>
            </span>
          </div>

          <div className="tc-br-review-card">
            <div className="tc-br-review-title">{preview.title}</div>

            {preview.labels.length > 0 && (
              <div className="tc-br-review-labels" aria-label="Issue labels">
                {preview.labels.map((lbl) => (
                  <StatusChip key={lbl} tone="neutral">
                    {lbl}
                  </StatusChip>
                ))}
              </div>
            )}

            <pre
              ref={reviewBodyRef}
              tabIndex={0}
              aria-label="Exact GitHub issue markdown body"
              className="tc-br-review-body"
              onScroll={checkReviewScroll}
            >
              {preview.body}
            </pre>

            {(preview.previewDataUrl || (report.asset && capturePreviewUrl)) && (
              <div className="tc-br-review-img-wrap">
                <span className="tc-br-disclosure-meta">
                  Attached picture
                  {report.asset
                    ? ` · ${report.asset.width}×${report.asset.height} · ${formatBytes(report.asset.bytes)}`
                    : ""}
                </span>
                <img
                  src={preview.previewDataUrl ?? capturePreviewUrl ?? ""}
                  alt="Exact redacted PNG to be uploaded"
                  className="tc-br-review-img"
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* DRAFT MODE */}
      {report && report.state === "draft" && (
        <>
          <div className="tc-br-section">
            <div className="tc-br-field-row">
              <Field
                htmlFor="tc-br-title"
                label={
                  <span className="tc-br-label-row">
                    <span>Title</span>
                    <span
                      className="tc-br-counter"
                      data-near-limit={
                        titleText.length >= BUG_REPORT_LIMITS.titleMax - 15
                          ? "true"
                          : undefined
                      }
                    >
                      {titleText.length}/{BUG_REPORT_LIMITS.titleMax}
                    </span>
                  </span>
                }
              >
                <TextInput
                  ref={titleInputRef}
                  id="tc-br-title"
                  value={titleText}
                  maxLength={BUG_REPORT_LIMITS.titleMax}
                  placeholder="Short summary of what broke"
                  onChange={(e) => handleTitleChange(e.target.value)}
                />
              </Field>

              <Field label="Area">
                <Dropdown<BugArea>
                  label="Bug area"
                  size="md"
                  value={report.area}
                  options={AREA_OPTIONS}
                  onChange={(area) => void updateDraft({ area })}
                />
              </Field>
            </div>

            <Field
              htmlFor="tc-br-body"
              label={
                <span className="tc-br-label-row">
                  <span>Description</span>
                  <span
                    className="tc-br-counter"
                    data-near-limit={
                      bodyText.length >= BUG_REPORT_LIMITS.bodyMax - 200
                        ? "true"
                        : undefined
                    }
                  >
                    {bodyText.length}/{BUG_REPORT_LIMITS.bodyMax}
                  </span>
                </span>
              }
              hint="File paths and secrets are removed for you. You check the final text before anything is posted."
            >
              <TextArea
                id="tc-br-body"
                rows={5}
                value={bodyText}
                maxLength={BUG_REPORT_LIMITS.bodyMax}
                placeholder="What happened, and what did you expect?"
                onChange={(e) => handleBodyChange(e.target.value)}
              />
            </Field>
          </div>

          {/* Picture section */}
          <div className="tc-br-section">
            <div className="tc-br-picture-bar">
              <h3 className="tc-br-section-title">Picture</h3>
              <div className="tc-br-picture-actions">
                {report.asset && capturePreviewUrl ? (
                  <>
                    <Button
                      tone={editorMode === "circle" ? "neutral" : "quiet"}
                      aria-pressed={editorMode === "circle"}
                      size="sm"
                      disabled={busy}
                      leading={<Circle size={14} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => setEditorMode("circle")}
                    >
                      Circle what&rsquo;s broken
                    </Button>
                    <Button
                      tone={editorMode === "covers" ? "neutral" : "quiet"}
                      aria-pressed={editorMode === "covers"}
                      size="sm"
                      disabled={busy}
                      leading={<EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => setEditorMode("covers")}
                    >
                      Edit covers
                    </Button>
                    <Button
                      tone="quiet"
                      size="sm"
                      disabled={busy}
                      leading={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                      onClick={() => void removeCapture()}
                    >
                      Remove
                    </Button>
                  </>
                ) : null}
              </div>
            </div>

            {report.asset && capturePreviewUrl ? (
              <BugReportCaptureEditor
                previewUrl={capturePreviewUrl}
                marks={report.marks ?? []}
                mode={editorMode}
                onModeChange={setEditorMode}
                onChangeMarks={(marks) => void updateMarks(marks)}
                onExitEdit={() => setEditorMode("covers")}
                busy={busy}
              />
            ) : report.asset ? (
              <div className="tc-br-picture-empty">
                <span className="tc-br-picture-empty-copy">
                  Picture attached ({report.asset.width}×{report.asset.height}, {formatBytes(report.asset.bytes)}). You’ll see it again before posting.
                </span>
                <div className="tc-br-picture-actions">
                  <Button
                    tone="neutral"
                    size="sm"
                    disabled={busy || apiUnavailable}
                    leading={<Crop size={14} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={startCapture}
                  >
                    Take another
                  </Button>
                  <Button
                    tone="quiet"
                    size="sm"
                    disabled={busy}
                    leading={<Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                    onClick={() => void removeCapture()}
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ) : (
              <div className="tc-br-picture-empty">
                <span className="tc-br-picture-empty-copy">
                  Optional. Terminals, chats, files, text boxes and web pages start covered.
                </span>
                <Button
                  tone="neutral"
                  size="sm"
                  disabled={busy || apiUnavailable}
                  busy={busyAction === "capture"}
                  leading={<Crop size={14} strokeWidth={1.75} aria-hidden="true" />}
                  onClick={startCapture}
                >
                  Take a picture
                </Button>
              </div>
            )}
          </div>

          {/* Similar reports (network ONLY on click), technical details and credit: one card, three rows. */}
          <div className="tc-br-group">
          <div className="tc-br-row">
            <div className="tc-br-toggle-row">
              <div className="tc-br-toggle-copy">
                <span className="tc-br-toggle-title">Similar reports</span>
                <span className="tc-br-toggle-sub">Searches GitHub only when you click</span>
              </div>
              <Button
                tone="quiet"
                size="sm"
                disabled={busy || apiUnavailable}
                busy={busyAction === "related"}
                leading={<Search size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => void findSimilar()}
              >
                Find similar
              </Button>
            </div>

            {relatedSearched && related.length === 0 && (
              <div className="tc-br-disclosure-meta">No similar reports found.</div>
            )}

            {related.length > 0 && (
              <div className="tc-br-related-list" role="list">
                {related.map((issue) => (
                  <button
                    key={issue.number}
                    type="button"
                    role="listitem"
                    className="tc-br-related-item"
                    onClick={() => openExternalUrl(issue.url)}
                  >
                    <span className="tc-br-related-num">#{issue.number}</span>
                    <span className="tc-br-related-title" title={issue.title}>
                      {issue.title}
                    </span>
                    <StatusChip tone={issue.state === "open" ? "ok" : "neutral"}>
                      {issue.state}
                    </StatusChip>
                    <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="tc-br-row">
            <div className="tc-br-toggle-row">
              <div className="tc-br-toggle-copy">
                <span className="tc-br-toggle-title">Technical details</span>
                <span className="tc-br-toggle-sub">{factsSummary}</span>
              </div>
              <Switch
                checked={report.diagnostics.include}
                label="Include technical details"
                disabled={busy}
                onChange={(includeDiagnostics) =>
                  void updateDraft({ includeDiagnostics })
                }
              />
            </div>

            {report.diagnostics.include && report.diagnostics.facts.length > 0 && (
              <div className="tc-br-facts" aria-label="Included technical facts">
                {report.diagnostics.facts.map((fact) => (
                  <span key={fact.key} className="tc-br-fact-pill">
                    <span className="tc-br-fact-key">{fact.label}:</span>
                    <span className="tc-br-fact-val">{fact.value}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="tc-br-row">
            <div className="tc-br-toggle-row">
              <div className="tc-br-toggle-copy">
                <span className="tc-br-toggle-title">Credit my GitHub name</span>
                <span className="tc-br-toggle-sub">
                  Shown publicly on the report
                </span>
              </div>
              <Switch
                checked={creditEnabled}
                label="Credit my GitHub name"
                disabled={busy}
                onChange={handleCreditToggle}
              />
            </div>

            {creditEnabled && (
              <Field
                htmlFor="tc-br-credit-handle"
                label="GitHub username"
                hint={
                  report.credit.mode === "verified"
                    ? "Matches your signed-in GitHub account."
                    : "Shown as unverified."
                }
              >
                <TextInput
                  id="tc-br-credit-handle"
                  size="sm"
                  value={creditHandle}
                  placeholder="your-github-handle"
                  onChange={(e) => handleCreditHandleChange(e.target.value)}
                />
              </Field>
            )}
          </div>
          </div>
        </>
      )}
    </Modal>
  );
}
