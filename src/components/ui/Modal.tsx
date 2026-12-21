import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBodyScrollLock } from "../../hooks/useBodyScrollLock";
import { useT } from "../../i18n/useT";
import { focusInitialDialogTarget, trapDialogTabKey } from "./ConfirmDialog";
import { useDismissLayer } from "./dismissStack";

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  /** Accessible dialog label (and visible heading when `header` is not custom). */
  title: ReactNode;
  /** Accessible aria-label override when `title` is not a plain string. */
  ariaLabel?: string;
  subtitle?: ReactNode;
  /** Optional left sidebar rail (e.g., Settings / Folder Settings navigation). */
  rail?: ReactNode;
  /** Optional custom header actions rendered beside the close button. */
  headerActions?: ReactNode;
  /** Optional footer bar anchored to the bottom of the dialog. */
  footer?: ReactNode;
  /** When true, backdrop clicks and Escape are temporarily disabled. */
  busy?: boolean;
  /** Dialog width CSS expression (e.g. `min(780px, 92vw)` or `560px`). */
  width?: string;
  /** Dialog height CSS expression (e.g. `min(620px, 84vh)`). */
  height?: string;
  /** Hide the default header (for modals that render their own internal header inside body/rail). */
  hideHeader?: boolean;
  /** Extra classes on the dialog surface. */
  className?: string;
  /** Extra classes on the scrollable body region. */
  bodyClassName?: string;
  children: ReactNode;
}

/**
 * Canonical Feynest Design System v1.0 Modal shell.
 *
 * - Portaled to `document.body` at `--z-modal` (700), below ConfirmDialog (800)
 *   and Dropdown menus (900).
 * - Opaque `--surface-pane` with `22px` squircle radius, `--divider-strong`,
 *   and `--shadow-elev-2` over `--scrim`.
 * - Registers on `dismissStack` so Escape closes only the topmost layer and
 *   portaled Dropdowns inside the modal never dismiss it.
 * - Traps Tab focus while open and restores focus to the opener on close.
 */
export function Modal({
  open,
  onClose,
  title,
  ariaLabel,
  subtitle,
  rail,
  headerActions,
  footer,
  busy = false,
  width = "min(680px, 92vw)",
  height,
  hideHeader = false,
  className = "",
  bodyClassName = "",
  children,
}: ModalProps) {
  useBodyScrollLock(open);
  const t = useT();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useDismissLayer({
    open,
    onDismiss: onClose,
    containerRef: dialogRef,
    canDismiss: () => !busy,
    dismissOnOutsideClick: false,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const timer = window.setTimeout(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      focusInitialDialogTarget(dialog, closeBtnRef.current);
    }, 0);

    return () => {
      window.clearTimeout(timer);
      const prev = previousFocusRef.current;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const trap = (e: KeyboardEvent) => trapDialogTabKey(dialog, e);
    window.addEventListener("keydown", trap, true);
    return () => window.removeEventListener("keydown", trap, true);
  }, [open]);

  if (!open) return null;

  const computedAriaLabel =
    ariaLabel ?? (typeof title === "string" ? title : "Dialog");

  return createPortal(
    <div
      className="tc-modal-backdrop tc-enter-fade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={computedAriaLabel}
        className={`tc-modal-dialog ${className}`.trim()}
        style={{ width, ...(height ? { height } : {}) }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {rail ? (
          <div className="tc-modal-split">
            <aside className="tc-modal-rail">{rail}</aside>
            <div className="tc-modal-main">
              {!hideHeader && (
                <div className="tc-modal-head">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <h2 className="tc-panel-title truncate">{title}</h2>
                    {subtitle && <span className="tc-panel-subtitle">{subtitle}</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {headerActions}
                    <button
                      ref={closeBtnRef}
                      type="button"
                      disabled={busy}
                      onClick={onClose}
                      className="tc-modal-close"
                      aria-label={t.close}
                    >
                      <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                        <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      </svg>
                    </button>
                  </div>
                </div>
              )}
              <div className={`tc-modal-body ${bodyClassName}`.trim()}>{children}</div>
              {footer && <div className="tc-modal-foot">{footer}</div>}
            </div>
          </div>
        ) : (
          <>
            {!hideHeader && (
              <div className="tc-modal-head">
                <div className="flex min-w-0 flex-1 flex-col">
                  <h2 className="tc-panel-title truncate">{title}</h2>
                  {subtitle && <span className="tc-panel-subtitle">{subtitle}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {headerActions}
                  <button
                    ref={closeBtnRef}
                    type="button"
                    disabled={busy}
                    onClick={onClose}
                    className="tc-modal-close"
                    aria-label={t.close}
                  >
                    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                      <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                </div>
              </div>
            )}
            <div className={`tc-modal-body ${bodyClassName}`.trim()}>{children}</div>
            {footer && <div className="tc-modal-foot">{footer}</div>}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
