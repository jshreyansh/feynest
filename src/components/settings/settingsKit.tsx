import { createContext, useContext, useEffect, useId, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CircleAlert, CircleCheck, Ellipsis, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { useDismissLayer } from "../ui/dismissStack";
import { IconButton } from "../ui/parts";

/* The plain pieces Settings lists are built from. No pictures or styles are
   imported here, so views that render outside the app (tests) can use them. */

/** A titled block: its name, how many, one action, then the content. */
export function Block({
  title,
  count,
  hint,
  action,
  children,
  settingId,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  title: ReactNode;
  count?: number;
  hint?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  settingId?: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-setting-id={settingId} {...rest} className="st-block">
      <div className="st-block-head">
        <div className="min-w-0">
          <h3 id={id} className="st-block-title">
            {title}
            {!!count && <span className="st-block-count">{count}</span>}
          </h3>
          {hint && <p className="tc-meta max-w-[84ch] text-pretty">{hint}</p>}
        </div>
        {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
      </div>
      {children}
    </section>
  );
}

/** One card holding rows with a line between them. */
export function List({ children, label, className = "" }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <div className={`st-list ${className}`.trim()} role={label ? "group" : undefined} aria-label={label}>
      {children}
    </div>
  );
}

/** A row: what it is, how it stands, and what you can do with it. */
export function Item({
  icon: Icon,
  tile,
  title,
  chips,
  meta,
  actions,
  muted = false,
  children,
  settingId,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  icon?: LucideIcon;
  /** In place of the icon: a mark or an avatar. */
  tile?: ReactNode;
  title: ReactNode;
  chips?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** Off or unavailable: the tile and name step back, the actions don't. */
  muted?: boolean;
  /** Full width, under the row. */
  children?: ReactNode;
  settingId?: string;
}) {
  return (
    <div data-setting-id={settingId} {...rest} className="st-item">
      <div className="st-item-row">
        {(tile || Icon) && (
          <span className={muted ? "st-dim" : undefined}>
            {tile ?? (Icon && <span className="st-tile" aria-hidden="true"><Icon size={15} strokeWidth={1.75} /></span>)}
          </span>
        )}
        <div className="st-item-text">
          <div className="st-item-head">
            <span className={`st-item-title ${muted ? "!text-[var(--text-metadata)]" : ""}`.trim()}>{title}</span>
            {chips}
          </div>
          {meta && <div className="st-item-meta">{meta}</div>}
        </div>
        {actions && <div className="st-item-actions">{actions}</div>}
      </div>
      {children}
    </div>
  );
}

export type NoteTone = "neutral" | "ok" | "warn" | "err";
const NOTE_ICONS: Record<NoteTone, LucideIcon> = { neutral: Info, ok: CircleCheck, warn: TriangleAlert, err: CircleAlert };

/** Something to know, in a box that says how much it matters. */
export function Note({
  tone = "neutral",
  icon,
  action,
  children,
  className: _className,
  ...rest
}: HTMLAttributes<HTMLDivElement> & { tone?: NoteTone; icon?: LucideIcon; action?: ReactNode }) {
  const Icon = icon ?? NOTE_ICONS[tone];
  return (
    <div {...rest} className="st-note" data-tone={tone}>
      <Icon size={14} strokeWidth={1.75} className="st-note-icon" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
      {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
    </div>
  );
}

/** Nothing here yet: what would be, and the way to put it there. */
export function Blank({ icon: Icon, title, children, action }: { icon: LucideIcon; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="st-blank">
      <span className="st-tile st-tile-lg" aria-hidden="true"><Icon size={20} strokeWidth={1.5} /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="st-card-title">{title}</span>
        {children && <span className="tc-meta max-w-[80ch] text-pretty">{children}</span>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

/** A bar that fills as something is used up. */
export function Gauge({ value, tone = "neutral", label }: { value: number; tone?: NoteTone; label: string }) {
  const at = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <span className="st-gauge" data-tone={tone} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={at}>
      <span style={{ width: `${at}%` }} />
    </span>
  );
}

export interface RowAction {
  label: string;
  /** A short word at the right, e.g. why it may not work now. */
  note?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

/** What a row can do beyond its main button. */
export function RowMenu({ label, items }: { label: string; items: readonly RowAction[] }) {
  const [place, setPlace] = useState<{ right: number; top?: number; bottom?: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = place !== null;
  const close = (refocus = true) => {
    setPlace(null);
    if (refocus) buttonRef.current?.focus();
  };
  useDismissLayer({ open, onDismiss: () => close(), containerRef: menuRef, triggerRef: buttonRef, dismissOnOutsideClick: true });

  useEffect(() => {
    if (!open) return;
    const away = () => setPlace(null);
    window.addEventListener("resize", away);
    window.addEventListener("scroll", away, true);
    menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => {
      window.removeEventListener("resize", away);
      window.removeEventListener("scroll", away, true);
    };
  }, [open]);

  const toggle = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (open || !r) return close(false);
    const right = window.innerWidth - r.right;
    setPlace(window.innerHeight - r.bottom < items.length * 34 + 20 ? { right, bottom: window.innerHeight - r.top + 6 } : { right, top: r.bottom + 6 });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      return close();
    }
    if (e.key === "Tab") return close(false);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    all[(all.indexOf(document.activeElement as HTMLButtonElement) + step + all.length) % all.length]?.focus();
  };

  return (
    <>
      <IconButton ref={buttonRef} label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle}>
        <Ellipsis size={15} strokeWidth={1.75} />
      </IconButton>
      {place && createPortal(
        <div ref={menuRef} role="menu" aria-label={label} className="tc-menu-pop" style={{ ...place, minWidth: 180 }} onKeyDown={onKeyDown}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={`tc-menu-option ${item.danger ? "!text-[var(--status-err-ink)]" : ""}`.trim()}
              onClick={() => {
                close();
                item.onSelect();
              }}
            >
              <span className="min-w-0 flex-1 text-left">{item.label}</span>
              {item.note && <span className="tc-menu-option-detail">{item.note}</span>}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}

/** The picture at the top of a card. It repeats what the words say, so readers skip it. */
export function Art({ children, height, className = "" }: { children: ReactNode; height?: number; className?: string }) {
  return (
    <div className={`st-art ${className}`.trim()} style={height ? { height } : undefined} aria-hidden="true">
      {children}
    </div>
  );
}

export interface OptionCard<T extends string> {
  value: T;
  label: ReactNode;
  hint?: ReactNode;
  /** A picture above the words. */
  art?: ReactNode;
  /** A small tile before them, for a compact card. */
  tile?: ReactNode;
}

/** One choice out of a few, each shown as what it looks like. Arrow keys move the choice. */
export function OptionCards<T extends string>({
  value,
  options,
  onChange,
  label,
  columns = 3,
  artHeight,
}: {
  value: T;
  options: readonly OptionCard<T>[];
  onChange: (next: T) => void;
  label: string;
  columns?: 1 | 2 | 3 | 4;
  artHeight?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const known = options.some((o) => o.value === value);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = options.findIndex((o) => o.value === value);
    const n = options.length;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown" ? (at + 1) % n
      : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (Math.max(at, 0) - 1 + n) % n
      : e.key === "Home" ? 0
      : e.key === "End" ? n - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    onChange(options[next].value);
    ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div ref={ref} role="radiogroup" aria-label={label} className={`st-grid st-grid-${columns}`} onKeyDown={onKeyDown}>
      {options.map((o, i) => {
        const checked = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked || (!known && i === 0) ? 0 : -1}
            className={`st-card st-option ${o.art ? "" : "st-option-row"}`.trim()}
            onClick={() => onChange(o.value)}
          >
            {o.art && <Art height={artHeight}>{o.art}</Art>}
            {o.tile}
            {o.art ? (
              <span className="st-card-body">
                <span className="flex items-center justify-between gap-2">
                  <span className="st-card-title">{o.label}</span>
                  <span className="st-check" aria-hidden="true"><Check size={11} strokeWidth={2.5} /></span>
                </span>
                {o.hint && <span className="tc-meta text-pretty">{o.hint}</span>}
              </span>
            ) : (
              <>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="st-card-title truncate">{o.label}</span>
                  {o.hint && <span className="tc-meta truncate">{o.hint}</span>}
                </span>
                <span className="st-check" aria-hidden="true"><Check size={11} strokeWidth={2.5} /></span>
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** A mark in a square tile: an agent's own icon, or the first letter of a name without one. */
export function MarkTile({ src, name, large = false, children }: { src?: string; name: string; large?: boolean; children?: ReactNode }) {
  return (
    <span className={`st-tile ${large ? "st-tile-lg" : ""}`.trim()} aria-hidden="true">
      {children ?? (src ? <img src={src} alt="" /> : name.trim().charAt(0).toUpperCase())}
    </span>
  );
}

/** Where agents' own icons come from. The page gives them, so the views below it need no image files. */
export const AgentMarks = createContext<(agent: string) => string | undefined>(() => undefined);
export function AgentTile({ agent, name }: { agent: string; name: string }) {
  return <MarkTile src={useContext(AgentMarks)(agent)} name={name} />;
}
