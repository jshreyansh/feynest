import type { MouseEvent, ReactNode } from "react";
import { foldedMarks, shortCount, type RowMark } from "./navListModel";
import type { DiffTotals } from "./chat/chatPlaceModel";
import "./nav-list.css";

/**
 * The rows and folding lists of the index panel, also used by the rail's
 * lists of what's open: what a thing is on the left, how it's doing on the
 * right.
 */

/** How a row is doing: amber needs you, a green ring is running, blue is a reply you haven't opened. */
export function StatusMark({ mark }: { mark: RowMark }) {
  if (mark === "run") return <span aria-hidden="true" data-mark="run" className="tc-nl-spin animate-spin motion-reduce:animate-none" />;
  return <span aria-hidden="true" data-mark={mark} className="tc-nl-dot" />;
}

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg className="tc-nl-chevron" data-shut={open ? undefined : ""} width="9" height="9" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

export function PlusGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function PinGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 2.5h4l-.6 4 2 2H4.6l2-2z" />
      <path d="M8 8.5v5" />
    </svg>
  );
}

export function StarGlyph({ label }: { label: string }) {
  return (
    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" className="shrink-0 text-[var(--status-warn)]" role="img" aria-label={label}>
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

export function TerminalGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M5 6.5l2 1.5-2 1.5M8.5 10h2.5" />
    </svg>
  );
}

export function WorktreeGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="5" cy="3.5" r="1.5" />
      <circle cx="5" cy="12.5" r="1.5" />
      <circle cx="11" cy="5.5" r="1.5" />
      <path d="M5 5v6M11 7c0 2.5-6 2-6 4" />
    </svg>
  );
}

/** Lines added and taken away, short enough for a button or a row's end. */
export function DiffCount({ totals }: { totals: DiffTotals | null | undefined }) {
  if (!totals || (totals.additions === 0 && totals.deletions === 0)) return null;
  return (
    <span className="tc-nl-diff">
      <span data-add="">+{shortCount(totals.additions)}</span> <span data-del="">−{shortCount(totals.deletions)}</span>
    </span>
  );
}

/** A small button on a row, there while you point at it. */
export function RowAction({ label, icon = false, onClick, children }: { label: string; icon?: boolean; onClick: (e: MouseEvent<HTMLButtonElement>) => void; children: ReactNode }) {
  return (
    <button type="button" className="tc-nl-act" data-icon={icon ? "" : undefined} title={label} aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** One row, one destination. */
export function NavRow({
  icon,
  name,
  mark = null,
  line,
  ask = false,
  right,
  lead,
  dim,
  selected,
  title,
  menuItem = false,
  pick = true,
  actions,
  onClick,
  onContextMenu,
}: {
  icon: ReactNode;
  name: string;
  mark?: RowMark | null;
  /** A second line: what it asks, does or said. */
  line?: ReactNode;
  /** The second line is a question for you. */
  ask?: boolean;
  /** Before the mark: an age, a count, what's running. */
  right?: ReactNode;
  /** Something is going on here: its name stands out. Follows the mark when not given. */
  lead?: boolean;
  dim?: boolean;
  selected?: boolean;
  title?: string;
  /** In a menu: the arrow keys reach it. */
  menuItem?: boolean;
  /** Takes you somewhere, so the panel closes when it's over the rest. False for a row that acts in place. */
  pick?: boolean;
  /** Buttons that take the status's place while you point at the row. */
  actions?: ReactNode;
  onClick: () => void;
  onContextMenu?: (e: MouseEvent<HTMLElement>) => void;
}) {
  const stands = lead ?? mark !== null;
  return (
    <div className="tc-nl-item" data-acts={actions ? "" : undefined} onContextMenu={onContextMenu}>
      <button
        type="button"
        role={menuItem ? "menuitem" : undefined}
        data-pick={menuItem ? "" : undefined}
        data-nav-pick={menuItem || !pick ? undefined : ""}
        aria-current={selected || undefined}
        title={actions ? undefined : title}
        aria-description={actions ? title : undefined}
        onClick={onClick}
        className="tc-nl-row"
        data-two={line ? "" : undefined}
        data-lead={stands ? "" : undefined}
        data-quiet={stands ? undefined : ""}
        data-dim={dim ? "" : undefined}
      >
        <span className="tc-nl-mark">{icon}</span>
        <span className="tc-nl-words">
          <span className="tc-nl-top">
            <span className="tc-nl-name">{name}</span>
            {(right || mark) && (
              <span className="tc-nl-right">
                {right}
                {mark && <StatusMark mark={mark} />}
              </span>
            )}
          </span>
          {line && <span className="tc-nl-line" data-ask={ask ? "" : undefined}>{line}</span>}
        </span>
      </button>
      {actions && <span className="tc-nl-acts">{actions}</span>}
    </div>
  );
}

/** A list with an arrow. Folded, it still shows what needs you, what's running and what's new. */
export function NavGroup({
  label,
  count,
  open,
  marks = [],
  onToggle,
  children,
}: {
  label: string;
  count?: number;
  open: boolean;
  /** Every row's mark. */
  marks?: readonly (RowMark | null)[];
  onToggle: () => void;
  children: ReactNode;
}) {
  const shown = open ? [] : foldedMarks(marks);
  return (
    <div className="tc-nl-group" role="group" aria-label={label}>
      <button type="button" className="tc-nl-head" aria-expanded={open} onClick={onToggle}>
        <Chevron open={open} />
        <span className="tc-nl-name">{label}</span>
        <span className="tc-nl-count">
          {shown.map((mark) => <StatusMark key={mark} mark={mark} />)}
          {count ? count : null}
        </span>
      </button>
      {open && children}
    </div>
  );
}
