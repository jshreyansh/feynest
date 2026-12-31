/**
 * Feynest Design System v1.0 — Canonical Foundation Primitives.
 *
 * Styling lives in `src/index.css` (`tc-btn`, `tc-input`, `tc-textarea`,
 * `tc-checkbox`, `tc-modal-*`, `tc-panel-head`, `tc-section-head`, `tc-row`,
 * `tc-chip`, `tc-switch`, `tc-seg`, `tc-kbd`, `tc-empty`, `tc-dropdown`,
 * `tc-menu-pop`). All primitives share semantic tokens and `dismissStack.ts`.
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { useDismissLayer } from "./dismissStack";

export { IconButton, type IconButtonSize, type IconButtonTone } from "./IconButton";
export { Modal, type ModalProps } from "./Modal";
export { ConfirmDialog, type ConfirmTone } from "./ConfirmDialog";

export type ButtonTone = "primary" | "neutral" | "quiet" | "danger";
export type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: ButtonTone;
  size?: ButtonSize;
  busy?: boolean;
  leading?: ReactNode;
  trailing?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    tone = "neutral",
    size = "sm",
    busy = false,
    leading,
    trailing,
    disabled,
    className = "",
    type = "button",
    children,
    ...rest
  },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      data-tone={tone}
      data-size={size}
      data-busy={busy ? "true" : undefined}
      aria-busy={busy || undefined}
      disabled={disabled || busy}
      className={`tc-btn ${className}`.trim()}
      {...rest}
    >
      {leading && <span className="flex shrink-0 items-center">{leading}</span>}
      {children}
      {trailing && <span className="flex shrink-0 items-center">{trailing}</span>}
    </button>
  );
});

export function Field({
  label,
  htmlFor,
  hint,
  error,
  className = "",
  children,
}: {
  label?: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`tc-field ${className}`.trim()}>
      {label && (
        <label htmlFor={htmlFor} className="tc-field-label">
          {label}
        </label>
      )}
      {children}
      {error ? (
        <span className="tc-field-error" role="alert">
          {error}
        </span>
      ) : (
        hint && <span className="tc-field-hint">{hint}</span>
      )}
    </div>
  );
}

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  size?: "sm" | "md";
  invalid?: boolean;
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  { size = "md", invalid, className = "", ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      data-size={size}
      aria-invalid={invalid || undefined}
      className={`tc-input ${className}`.trim()}
      {...rest}
    />
  );
});

export interface TextAreaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  { invalid, className = "", ...rest },
  ref,
) {
  return (
    <textarea
      ref={ref}
      aria-invalid={invalid || undefined}
      className={`tc-textarea ${className}`.trim()}
      {...rest}
    />
  );
});

export interface SearchInputProps extends Omit<TextInputProps, "type" | "value" | "onChange"> {
  value: string;
  onChange: (next: string) => void;
  clearLabel?: string;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onChange, clearLabel = "Clear search", size = "sm", className = "", ...rest },
  ref,
) {
  const hasValue = value.length > 0;
  return (
    <div className={`tc-search-wrap ${className}`.trim()} data-has-clear={hasValue ? "true" : undefined}>
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="tc-search-icon"
      >
        <circle cx="7" cy="7" r="4.5" />
        <path d="M10.5 10.5L14 14" />
      </svg>
      <TextInput
        ref={ref}
        type="search"
        size={size}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        {...rest}
      />
      {hasValue && (
        <button
          type="button"
          className="tc-search-clear"
          aria-label={clearLabel}
          onClick={() => onChange("")}
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      )}
    </div>
  );
});

export function Checkbox({
  checked,
  onChange,
  label,
  description,
  disabled,
  className = "",
  id: explicitId,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
  id?: string;
}) {
  const autoId = useId();
  const id = explicitId ?? autoId;
  return (
    <label
      htmlFor={id}
      data-checked={checked ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
      className={`tc-checkbox ${className}`.trim()}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="tc-checkbox-input"
      />
      <span className="tc-checkbox-box" aria-hidden="true">
        {checked && (
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="tc-checkbox-label">{label}</span>
        {description && <span className="tc-checkbox-desc">{description}</span>}
      </span>
    </label>
  );
}

export function PanelHeader({
  title,
  subtitle,
  leading,
  back,
  meta,
  tabs,
  actions,
  className = "",
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  /** Optional back button placed before leading/title. */
  back?: ReactNode;
  /** An avatar or icon before the title. */
  leading?: ReactNode;
  /** Optional compact status or count pill next to the title. */
  meta?: ReactNode;
  /** Optional centered or inline header controls. */
  tabs?: ReactNode;
  /** Icon buttons on the right; the collapse button goes last. */
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`tc-panel-head ${className}`.trim()}>
      {back}
      {leading}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 items-center gap-2">
          <span className="tc-panel-title truncate">{title}</span>
          {meta && <span className="flex shrink-0 items-center">{meta}</span>}
        </div>
        {subtitle && <span className="tc-panel-subtitle">{subtitle}</span>}
      </div>
      {tabs && <div className="flex shrink-0 items-center">{tabs}</div>}
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </div>
  );
}

export function SectionHeader({
  label,
  count,
  action,
  className = "",
}: {
  label: ReactNode;
  count?: number | string;
  /** A small icon button at the right, e.g. +. */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`tc-section-head ${className}`}>
      <span className="tc-eyebrow">{label}</span>
      {count !== undefined && <span className="tc-count">{count}</span>}
      {action && <span className="ml-auto flex items-center">{action}</span>}
    </div>
  );
}

export type ChipTone = "neutral" | "ok" | "warn" | "err" | "info" | "live" | "ask" | "error";

export function StatusChip({ tone = "neutral", dot, title, children }: { tone?: ChipTone; dot?: boolean; title?: string; children: ReactNode }) {
  const toneClass = tone === "neutral" ? "" : ` tc-chip-${tone}`;
  return (
    <span className={`tc-chip${toneClass}`} title={title}>
      {(dot ?? tone !== "neutral") && <span className="tc-chip-dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Read by screen readers; the visible label sits beside the switch. */
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="tc-switch"
      onClick={() => onChange(!checked)}
    />
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  fill,
  as = "tabs",
  className = "",
}: {
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string; disabled?: boolean }[];
  onChange: (next: T) => void;
  label: string;
  /** Stretch the options to the full width. */
  fill?: boolean;
  /** Use `"tabs"` for view switching or `"radio"` for setting/value choices. */
  as?: "tabs" | "radio";
  className?: string;
}) {
  const groupRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const enabled = options.filter((o) => !o.disabled);
    if (enabled.length === 0) return;
    const currentIdx = enabled.findIndex((o) => o.value === value);
    let nextIdx: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % enabled.length;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIdx = currentIdx < 0 ? enabled.length - 1 : (currentIdx - 1 + enabled.length) % enabled.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = enabled.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const target = enabled[nextIdx];
    onChange(target.value);
    requestAnimationFrame(() => {
      const btn = groupRef.current?.querySelector<HTMLButtonElement>(`[data-seg-val="${CSS.escape(target.value)}"]`);
      btn?.focus();
    });
  };

  return (
    <div
      ref={groupRef}
      role={as === "radio" ? "radiogroup" : "tablist"}
      aria-label={label}
      className={`tc-seg${fill ? " tc-seg-fill" : ""} ${className}`.trim()}
      onKeyDown={onKeyDown}
    >
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            data-seg-val={o.value}
            role={as === "radio" ? "radio" : "tab"}
            aria-selected={as === "tabs" ? active : undefined}
            aria-checked={as === "radio" ? active : undefined}
            tabIndex={active ? 0 : -1}
            disabled={o.disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** A keyboard shortcut, one chip per key or one for the whole chord. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="tc-kbd">{children}</kbd>;
}

export function EmptyState({
  children,
  icon,
  title,
  description,
  action,
  className = "",
}: {
  children?: ReactNode;
  icon?: ReactNode;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  if (!icon && !title && !description && !action) {
    return <div className={`tc-empty ${className}`.trim()}>{children}</div>;
  }
  return (
    <div className={`tc-empty flex flex-col items-center justify-center gap-2 py-8 text-center ${className}`.trim()}>
      {icon && <div className="text-[var(--text-muted)]">{icon}</div>}
      {title && <div className="text-[13px] font-medium text-[var(--text-primary)]">{title}</div>}
      {description && <div className="max-w-[340px] text-[12px] text-[var(--text-secondary)]">{description}</div>}
      {children}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function ListRow({
  icon,
  title,
  meta,
  trailing,
  trailingActions,
  selected,
  className = "",
  ...rest
}: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  /** Non-interactive trailing content (timestamp, chip, count). */
  trailing?: ReactNode;
  /** Interactive trailing buttons rendered as siblings (never nested inside the row <button>). */
  trailingActions?: ReactNode;
  selected?: boolean;
  className?: string;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">) {
  if (trailingActions) {
    return (
      <div className={`tc-row-wrap ${className}`.trim()} data-selected={selected ? "true" : undefined}>
        <button type="button" data-selected={selected ? "true" : undefined} className="tc-row min-w-0" {...rest}>
          {icon && <span className="flex shrink-0 items-center">{icon}</span>}
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="tc-row-title">{title}</span>
            {meta && <span className="tc-row-meta">{meta}</span>}
          </span>
          {trailing && <span className="flex shrink-0 items-center gap-1.5">{trailing}</span>}
        </button>
        <div className="tc-row-actions">{trailingActions}</div>
      </div>
    );
  }
  return (
    <button type="button" data-selected={selected ? "true" : undefined} className={`tc-row w-[calc(100%-12px)] ${className}`.trim()} {...rest}>
      {icon && <span className="flex shrink-0 items-center">{icon}</span>}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="tc-row-title">{title}</span>
        {meta && <span className="tc-row-meta">{meta}</span>}
      </span>
      {trailing && <span className="flex shrink-0 items-center gap-1.5">{trailing}</span>}
    </button>
  );
}

/**
 * One answer to an agent's question: a full-width row that grows with its
 * text, marked by a number (pick to send), a radio or a checkbox. Used in
 * the chat's questions and in a task that needs you.
 */
export function ChoiceRow({
  label,
  description,
  marker,
  index,
  selected,
  onPick,
}: {
  label: ReactNode;
  description?: ReactNode;
  marker: "number" | "radio" | "check";
  /** 0-based position, shown as 1, 2, 3 for the number marker. */
  index?: number;
  selected?: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role={marker === "number" ? undefined : marker === "radio" ? "radio" : "checkbox"}
      aria-checked={marker === "number" ? undefined : !!selected}
      data-selected={selected ? "true" : undefined}
      className="tc-choice"
      onClick={(e) => {
        e.stopPropagation();
        onPick();
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <span className="tc-choice-mark" data-marker={marker} aria-hidden="true">
        {marker === "number" ? (index ?? 0) + 1 : marker === "check" && selected ? (
          <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3.5 8.5l3 3 6-7" />
          </svg>
        ) : null}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="tc-choice-label">{label}</span>
        {description && <span className="tc-choice-desc">{description}</span>}
      </span>
    </button>
  );
}

export interface DropdownOption<T extends string> {
  value: T;
  label: string;
  detail?: string;
  disabled?: boolean;
}

/**
 * Feynest's own dropdown, in place of the system's <select> menu: a chip that
 * opens a portaled frosted menu at `--z-menu` (above modals & WirePanel),
 * integrated with `dismissStack.ts`. Supports disabled options, placeholder,
 * Arrow/Home/End/typeahead navigation, viewport edge clamping, and scroll/resize
 * dismissal.
 */
export function Dropdown<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "sm",
  width,
  placeholder,
  disabled = false,
  className = "",
}: {
  value: T;
  options: readonly DropdownOption<T>[];
  onChange: (next: T) => void;
  /** Read by screen readers; the chip shows the chosen option. */
  label: string;
  size?: "sm" | "md";
  /** A fixed width for the chip; it fits its label otherwise. */
  width?: number;
  /** Text shown when `value` matches no option. */
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; minWidth: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const typeaheadRef = useRef<{ buffer: string; timer: number | null }>({ buffer: "", timer: null });
  const current = options.find((o) => o.value === value);

  const computePlace = useCallback(() => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (!r) return null;
    const margin = 8;
    const menuWidth = Math.min(320, Math.max(r.width, 160));
    const clampedLeft = Math.max(margin, Math.min(r.left, window.innerWidth - menuWidth - margin));
    const roomBelow = window.innerHeight - r.bottom;
    const estimate = Math.min(320, options.length * 34 + 12);
    return roomBelow < estimate + 12
      ? { left: clampedLeft, bottom: window.innerHeight - r.top + 6, minWidth: r.width }
      : { left: clampedLeft, top: r.bottom + 6, minWidth: r.width };
  }, [options.length]);

  const show = () => {
    if (disabled) return;
    const nextPlace = computePlace();
    if (!nextPlace) return;
    setPlace(nextPlace);
    setOpen(true);
  };

  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  }, []);

  useDismissLayer({
    open,
    onDismiss: () => close(true),
    containerRef: menuRef,
    triggerRef: buttonRef,
    dismissOnOutsideClick: true,
    dismissOnEscape: true,
  });

  useEffect(() => {
    if (!open) return;
    const onResize = () => {
      const next = computePlace();
      if (next) setPlace(next);
    };
    const onScroll = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      // Only close when the viewport or an ancestor of the trigger scrolls —
      // never when an unrelated sibling (e.g. a streaming chat thread) scrolls.
      const scrolledHost =
        e.target === document ||
        e.target === window ||
        (e.target instanceof Node && Boolean(buttonRef.current && e.target.contains(buttonRef.current)));
      if (!scrolledHost) return;
      setOpen(false);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);

    // Focus the selected enabled option without scrolling the host container.
    requestAnimationFrame(() => {
      const items = [
        ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]:not(:disabled)") ?? []),
      ];
      const chosen = items.find((el) => el.getAttribute("aria-checked") === "true");
      (chosen ?? items[0])?.focus({ preventScroll: true });
    });

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, computePlace]);

  useEffect(() => {
    return () => {
      if (typeaheadRef.current.timer !== null) {
        window.clearTimeout(typeaheadRef.current.timer);
      }
    };
  }, []);

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]:not(:disabled)") ?? []),
    ];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      items[(at + 1) % items.length]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      items[(at - 1 + items.length) % items.length]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === "Tab") {
      close(false);
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const ta = typeaheadRef.current;
      ta.buffer += e.key.toLowerCase();
      if (ta.timer !== null) window.clearTimeout(ta.timer);
      ta.timer = window.setTimeout(() => {
        ta.buffer = "";
        ta.timer = null;
      }, 500);
      const match = items.find((el) =>
        (el.dataset.label ?? el.textContent ?? "").trim().toLowerCase().startsWith(ta.buffer),
      );
      match?.focus();
    }
  };

  const displayLabel = current?.label ?? placeholder ?? "";

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${displayLabel}`}
        title={displayLabel}
        data-size={size}
        className={`tc-dropdown ${className}`.trim()}
        style={width ? { width } : undefined}
        onClick={() => (open ? close(false) : show())}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!open) show();
          }
        }}
      >
        <span className={`min-w-0 flex-1 truncate text-left ${!current && placeholder ? "text-[var(--text-muted)]" : ""}`}>
          {displayLabel}
        </span>
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="shrink-0 opacity-70">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open &&
        place &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={label}
            className="tc-menu-pop"
            style={{ left: place.left, top: place.top, bottom: place.bottom, minWidth: place.minWidth }}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={onMenuKey}
          >
            {options.map((o) => (
              <button
                key={o.value}
                type="button"
                role="menuitemradio"
                aria-checked={o.value === value}
                disabled={o.disabled}
                data-label={o.label}
                className="tc-menu-option"
                onClick={() => {
                  if (o.disabled) return;
                  onChange(o.value);
                  close(true);
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{o.label}</span>
                  {o.detail && <span className="tc-menu-option-detail">{o.detail}</span>}
                </span>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="tc-menu-check">
                  <path d="M3.5 8.5l3 3 6-7" />
                </svg>
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
