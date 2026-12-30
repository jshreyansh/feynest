import { useState } from "react";
import { Check, Copy, ExternalLink, RotateCcw, Trash2 } from "lucide-react";
import type { BugReport } from "../../shared/bug-report";
import { Button, ConfirmDialog, StatusChip } from "../components/ui/parts";
import {
  describeBugReportReceipt,
  openExternalUrl,
  type ReceiptDescriptor,
} from "./bugReportStore";
import "./bugReport.css";

export { describeBugReportReceipt, type ReceiptDescriptor };

export interface BugReportReceiptProps {
  report: BugReport;
  busy?: boolean;
  onOpenIssue?: (url: string) => void;
  onCopyLink?: (url: string) => void;
  onRemovePicture?: () => Promise<unknown> | void;
  onTryAgain?: () => void;
  onOpenInGitHub?: () => void;
  onDismiss?: () => void;
}

export function BugReportReceipt({
  report,
  busy = false,
  onOpenIssue,
  onCopyLink,
  onRemovePicture,
  onTryAgain,
  onOpenInGitHub,
  onDismiss,
}: BugReportReceiptProps) {
  const [copied, setCopied] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  const desc = describeBugReportReceipt(report);
  const issueUrl = report.receipt?.url ?? "";

  const handleOpen = () => {
    if (!issueUrl) return;
    if (onOpenIssue) onOpenIssue(issueUrl);
    else openExternalUrl(issueUrl);
  };

  const handleCopy = async () => {
    if (!issueUrl) return;
    if (onCopyLink) {
      onCopyLink(issueUrl);
    } else if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(issueUrl).catch(() => undefined);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const handleConfirmRemove = async () => {
    if (!onRemovePicture) {
      setConfirmRemove(false);
      return;
    }
    setRemoving(true);
    try {
      await onRemovePicture();
    } finally {
      setRemoving(false);
      setConfirmRemove(false);
    }
  };

  return (
    <>
      <div
        className="tc-br-receipt"
        role="status"
        aria-live="polite"
        data-receipt-state={desc.state}
      >
        <div className="tc-br-receipt-head">
          <div className="tc-br-receipt-headline">{desc.headline}</div>
          <StatusChip tone={desc.chipTone}>{desc.chipLabel}</StatusChip>
        </div>

        {report.title.trim() && (
          <div className="tc-br-receipt-title" title={report.title}>
            {report.title}
          </div>
        )}

        {desc.note && <div className="tc-br-receipt-note">{desc.note}</div>}

        <div className="tc-br-receipt-actions">
          {desc.canOpen && (
            <Button
              tone="primary"
              size="sm"
              disabled={busy}
              leading={<ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />}
              onClick={handleOpen}
            >
              Open
            </Button>
          )}

          {desc.canCopyLink && (
            <Button
              tone="neutral"
              size="sm"
              disabled={busy}
              leading={
                copied ? (
                  <Check size={13} strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
                )
              }
              onClick={() => void handleCopy()}
            >
              {copied ? "Copied" : "Copy link"}
            </Button>
          )}

          {desc.canRemovePicture && onRemovePicture && (
            <Button
              tone="quiet"
              size="sm"
              disabled={busy || removing}
              className="tc-br-danger-quiet"
              leading={<Trash2 size={13} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => setConfirmRemove(true)}
            >
              Remove picture
            </Button>
          )}

          {desc.canTryAgain && onTryAgain && (
            <Button
              tone="primary"
              size="sm"
              disabled={busy}
              leading={<RotateCcw size={13} strokeWidth={1.75} aria-hidden="true" />}
              onClick={onTryAgain}
            >
              Try again
            </Button>
          )}

          {desc.canOpenInGitHub && onOpenInGitHub && (
            <Button
              tone="quiet"
              size="sm"
              disabled={busy}
              leading={<ExternalLink size={13} strokeWidth={1.75} aria-hidden="true" />}
              onClick={onOpenInGitHub}
            >
              Open in GitHub instead
            </Button>
          )}

          {onDismiss && (
            <Button
              tone="quiet"
              size="sm"
              disabled={busy}
              onClick={onDismiss}
            >
              Dismiss
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove picture?"
        body="This removes the picture from Feynest's host so it stops loading on the GitHub issue. Copies already saved or cached by GitHub or others cannot be recalled."
        confirmLabel="Remove picture"
        busyLabel="Removing…"
        confirmTone="danger"
        busy={removing}
        focusCancel
        onCancel={() => setConfirmRemove(false)}
        onConfirm={() => void handleConfirmRemove()}
      />
    </>
  );
}
