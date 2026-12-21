import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock } from "../../hooks/useBodyScrollLock";
import { useT } from "../../i18n/useT";
import { useDismissLayer } from "./dismissStack";

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(dialog: HTMLElement): HTMLElement[] {
  return Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

export function focusInitialDialogTarget(
  dialog: HTMLElement,
  confirmButton: HTMLButtonElement | null,
): void {
  const active = document.activeElement;
  if (active instanceof Node && dialog.contains(active)) return;

  const autoFocusTarget = dialog.querySelector<HTMLElement>("[autofocus]");
  autoFocusTarget?.focus();
  if (
    document.activeElement instanceof Node &&
    dialog.contains(document.activeElement)
  ) {
    return;
  }

  confirmButton?.focus();
  if (
    document.activeElement instanceof Node &&
    dialog.contains(document.activeElement)
  ) {
    return;
  }

  getFocusableElements(dialog)[0]?.focus();
}

export function trapDialogTabKey(
  dialog: HTMLElement,
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">,
): void {
  if (event.key !== "Tab") return;
  const focusable = getFocusableElements(dialog);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  const activeInside = active instanceof Node && dialog.contains(active);
  if (!activeInside) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && active === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

export type ConfirmTone = "neutral" | "danger";

interface Props {
  open: boolean;
  title: string;
  /**
   * Body content. May be a plain string, or arbitrary nodes (e.g. when the
   * caller wants to embed a type-to-confirm input or extra metadata).
   */
  body: ReactNode;
  confirmLabel: string;
  /**
   * Label shown on the confirm button while {@link busy} is true. Defaults to
   * `confirmLabel` if omitted.
   */
  busyLabel?: string;
  confirmTone?: ConfirmTone;
  /** When true, the confirm button shows busy state and dismissal is gated. */
  busy?: boolean;
  /** Independent of busy — for type-to-confirm gating. */
  disableConfirm?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  /**
   * Optional override of the cancel label. Defaults to the i18n `cancel`
   * string.
   */
  cancelLabel?: string;
  /** Focus the cancel button first, when cancel is the safe answer. */
  focusCancel?: boolean;
}

/**
 * Single confirmation primitive for destructive / consequential actions in
 * the right panel. Always renders via portal so it sits above the panel
 * stacking context.
 *
 * Behavior:
 * - Click on the backdrop dismisses (gated on `!busy`).
 * - Escape dismisses (gated on `!busy`).
 * - Enter on the confirm button triggers it via native button semantics.
 *
 * Styling derives from `confirmTone`. The danger tone matches the existing
 * delete-from-disk modal so the migration is a visual no-op for that flow.
 */
export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  busyLabel,
  confirmTone = "neutral",
  busy = false,
  disableConfirm = false,
  onCancel,
  onConfirm,
  cancelLabel,
  focusCancel = false,
}: Props) {
  useBodyScrollLock(open);
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useDismissLayer({
    open,
    onDismiss: onCancel,
    containerRef: dialogRef,
    canDismiss: () => !busy,
    dismissOnOutsideClick: false,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Defer one tick so any caller-provided body input can grab focus
    // first if it autoFocuses; otherwise focus lands on the confirm button.
    const id = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      focusInitialDialogTarget(dialog, focusCancel ? cancelRef.current : confirmRef.current);
    }, 0);
    return () => {
      window.clearTimeout(id);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) prev.focus();
      previousFocusRef.current = null;
    };
  }, [open, focusCancel]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;

    const trap = (e: KeyboardEvent) => {
      trapDialogTabKey(dialog, e);
    };
    window.addEventListener("keydown", trap, true);
    return () => window.removeEventListener("keydown", trap, true);
  }, [open]);

  if (!open) return null;

  const confirmBaseClass = "tc-btn";
  const confirmToneAttr = confirmTone === "danger" ? "danger" : "primary";

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-[var(--z-confirm)] flex items-center justify-center bg-[var(--scrim)] p-5"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="tc-squircle flex max-h-[85vh] w-[460px] max-w-[90vw] flex-col border border-[var(--divider-strong)] bg-[var(--surface-pane)] p-5 shadow-[var(--shadow-elev-2)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-2.5 flex shrink-0 items-start justify-between gap-2">
          <div className="text-[14px] font-semibold text-[var(--text-primary)]">
            {title}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="tc-modal-close shrink-0"
            aria-label={t.close}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path
                d="M2 2L8 8M8 2L2 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <div className="mb-5 min-h-0 flex-1 overflow-y-auto overflow-x-hidden whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {body}
        </div>
        <div className="flex shrink-0 justify-end gap-2">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            data-tone="neutral"
            className="tc-btn"
          >
            {cancelLabel ?? t.cancel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy || disableConfirm}
            onClick={onConfirm}
            data-tone={confirmToneAttr}
            data-busy={busy ? "true" : undefined}
            className={confirmBaseClass}
          >
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
