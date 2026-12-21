import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { checkForUpdates, useUpdaterStore } from "../stores/updaterStore";
import { useT } from "../i18n/useT";
import { useLocaleStore } from "../stores/localeStore";
import { renderMarkdown } from "../utils/markdownClass";

interface Props {
  onClose: () => void;
}

function extractLocalizedNotes(notes: string, locale: string): string {
  const zhMatch = notes.match(/<!--\s*zh\s*-->([\s\S]*?)<!--\s*\/zh\s*-->/);
  if (locale === "zh" && zhMatch) return zhMatch[1].trim();
  return notes.replace(/<!--\s*zh\s*-->[\s\S]*?<!--\s*\/zh\s*-->/g, "").trim();
}

export function UpdateModal({ onClose }: Props) {
  useBodyScrollLock(true);
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const { status, info, downloadPercent, errorMessage, checked } = useUpdaterStore();
  const titleId = useId();
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [installed, setInstalled] = useState<string | null>(null);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (status !== "ready") setRestarting(false);
  }, [status]);

  useEffect(() => {
    let live = true;
    window.feynest.updater
      .getVersion()
      .then((version) => live && setInstalled(version))
      .catch((error: unknown) => console.warn("[Feynest] Couldn't read the app version", error));
    return () => {
      live = false;
    };
  }, []);

  const handleInstall = useCallback(() => {
    if (restarting) return;
    setRestarting(true);
    window.feynest.updater.install();
  }, [restarting]);

  const handleRetry = useCallback(() => {
    void checkForUpdates();
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  useEffect(() => {
    if (status === "ready" || status === "error" || status === "idle") {
      const id = window.setTimeout(() => primaryRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [status]);

  const handleChangelogClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const anchor = (e.target as HTMLElement).closest("a");
      if (!anchor) return;
      e.preventDefault();
      const href = anchor.getAttribute("href");
      if (href && /^https?:\/\//.test(href)) {
        window.open(href);
      }
    },
    [],
  );

  const rawNotes =
    typeof info?.releaseNotes === "string" ? info.releaseNotes : "";
  const notes = extractLocalizedNotes(rawNotes, locale);
  // Release notes originate outside the renderer (currently GitHub release
  // metadata). Always sanitize them before inserting the result as HTML.
  const changelogHtml = notes ? renderMarkdown(notes) : "";

  // A single primary slot drives the right-hand button across every
  // status, so the footer's width and rhythm don't pop when state moves
  // from downloading → ready.
  const primary: { label: string; disabled: boolean; onClick: () => void } | null =
    status === "ready"
      ? { label: t.update_modal_restart, disabled: restarting, onClick: handleInstall }
      : status === "error"
        ? { label: t.update_modal_retry, disabled: false, onClick: handleRetry }
        : status === "downloading"
          ? {
              label: t.update_modal_downloading(downloadPercent),
              disabled: true,
              onClick: () => {},
            }
          : status === "checking"
            ? { label: t.update_checking_short, disabled: true, onClick: () => {} }
            : checked === "up-to-date"
              ? { label: t.update_modal_done, disabled: false, onClick: onClose }
              : checked === "failed" || checked === "misplaced"
                ? { label: t.update_modal_retry, disabled: false, onClick: handleRetry }
                : { label: t.update_check, disabled: false, onClick: handleRetry };

  // With no release to show, the dialog says where the check is: under way,
  // nothing newer, couldn't connect, or not checked yet. It used to go blank.
  const statusText: { line: string; hint: string | null } | null =
    status === "checking"
      ? { line: t.update_modal_checking_body, hint: t.update_modal_checking_hint }
      : status !== "idle"
        ? null
        : checked === "up-to-date"
          ? { line: t.update_modal_latest, hint: installed ? t.update_modal_installed(installed) : null }
          : checked === "misplaced"
            ? { line: t.update_modal_misplaced, hint: t.update_modal_misplaced_hint }
            : checked === "failed"
            ? { line: t.update_modal_check_failed, hint: t.update_modal_check_failed_hint }
            : { line: t.update_modal_idle, hint: installed ? t.update_modal_installed(installed) : null };
  // "Later" is for an update on its way; otherwise there's nothing to postpone.
  const secondaryLabel =
    status === "downloading" || status === "ready" || status === "error"
      ? t.update_modal_later
      : checked === "up-to-date" && status === "idle"
        ? null
        : t.update_modal_close;

  const cancelButtonClass =
    "tc-ui px-3 py-1.5 rounded-md transition-colors duration-150 border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)]";

  // Inverted neutral instead of a saturated CTA: the project's palette is
  // a restrained warm grayscale, so green/blue/etc. would clash. Pairing
  // --text-primary against --bg gives ~14:1 contrast and the maximum
  // visual weight available without leaving the neutral family. font-
  // semibold (over tc-ui's medium) anchors the glyph strokes against
  // the bright fill so the label stops feeling washed out.
  const primaryEnabledClass =
    "text-[length:var(--text-sm)] font-semibold leading-[var(--leading-snug)] tracking-[var(--tracking-title)] px-3 py-1.5 rounded-md transition-colors duration-150 bg-[var(--text-primary)] text-[var(--bg)] hover:opacity-90";
  const primaryDisabledClass =
    "text-[length:var(--text-sm)] font-medium leading-[var(--leading-snug)] px-3 py-1.5 rounded-md bg-[var(--surface)] text-[var(--text-muted)] cursor-not-allowed";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="tc-enter-fade fixed inset-0 z-[var(--z-modal)] flex items-center justify-center bg-[var(--scrim)]"
      onClick={onClose}
    >
      <div
        className="tc-enter-fade-up w-[480px] max-h-[80vh] flex flex-col rounded-xl border border-[var(--border)] bg-[var(--bg)]"
        style={{ boxShadow: "var(--shadow-elev-2)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--border)]">
          <div className="min-w-0">
            <h2 id={titleId} className="tc-title">
              {status === "ready"
                ? t.update_modal_title_ready
                : t.update_modal_title}
            </h2>
            {info && <p className="tc-meta mt-0.5">v{info.version}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.cancel}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-150"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
              <path
                d="M4 4L12 12M12 4L4 12"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {changelogHtml && (
          <div className="flex-1 min-h-0 overflow-auto px-5 py-4">
            <div
              className="tc-body-sm prose prose-sm dark:prose-invert max-w-none text-[var(--text-secondary)] [&_h1]:text-[15px] [&_h2]:text-[14px] [&_h3]:text-[13px] [&_h1]:text-[var(--text-primary)] [&_h2]:text-[var(--text-primary)] [&_h3]:text-[var(--text-primary)] [&_a]:text-[var(--accent)] [&_code]:text-[var(--accent)] [&_code]:bg-[var(--surface)] [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_ul]:pl-4 [&_li]:my-0.5"
              onClick={handleChangelogClick}
              dangerouslySetInnerHTML={{ __html: changelogHtml }}
            />
          </div>
        )}

        {statusText && !changelogHtml && (
          <div className="px-5 py-4" aria-live="polite">
            <p className="tc-body-sm text-[var(--text-primary)]">{statusText.line}</p>
            {statusText.hint && <p className="tc-meta mt-1 text-[var(--text-muted)]">{statusText.hint}</p>}
          </div>
        )}

        {status === "downloading" && (
          <div className="px-5 pt-2 pb-1">
            <div
              role="progressbar"
              aria-valuenow={Math.round(downloadPercent)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 rounded-full bg-[var(--surface)] overflow-hidden"
            >
              <div
                className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-deliberate"
                style={{ width: `${downloadPercent}%` }}
              />
            </div>
          </div>
        )}

        {status === "error" && (
          <div className="px-5 pt-2 pb-1">
            <p className="tc-meta text-[var(--red)]">
              {errorMessage || t.update_modal_download_failed}
            </p>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-[var(--border)]">
          {secondaryLabel && (
            <button
              type="button"
              onClick={onClose}
              className={cancelButtonClass}
            >
              {secondaryLabel}
            </button>
          )}
          {primary && (
            <button
              ref={primaryRef}
              type="button"
              onClick={primary.onClick}
              disabled={primary.disabled}
              className={
                primary.disabled ? primaryDisabledClass : primaryEnabledClass
              }
            >
              {primary.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
