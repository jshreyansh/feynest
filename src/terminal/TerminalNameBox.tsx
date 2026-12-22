import { useCallback, useEffect, useRef, useState } from "react";
import {
  toggleTerminalStarredInScene,
  updateTerminalCustomTitleInScene,
} from "../actions/terminalSceneActions";
import { useT } from "../i18n/useT";

/**
 * A terminal's name box: its star, its name, and the pencil to rename it
 * (T-87). The same on its canvas tile and in its Grid tab, so a name given
 * in one is the name in the other. Double-click or the pencil renames;
 * Enter keeps it, Esc leaves it as it was, an empty name gives the tile
 * back the name it was given.
 */
export function TerminalNameBox({
  terminal,
  projectId,
  worktreeId,
  name,
  summarizing = false,
  listenForRename,
  beforeEdit,
  summarizingText,
  variant = "tile",
  className = "",
}: {
  terminal: { id: string; customTitle?: string; starred?: boolean };
  projectId: string;
  worktreeId: string;
  /** What it's called when you haven't named it (its agent name). */
  name: string | null;
  summarizing?: boolean;
  /**
   * Whether the rename shortcut (feynest:focus-custom-title) opens this box.
   * Only the one in view does, or a hidden tile would take the typing.
   */
  listenForRename: boolean;
  /** Runs before an edit starts; true means it handled the gesture instead. */
  beforeEdit?: () => boolean;
  summarizingText?: string;
  /** `"header"` renders crisp sans-serif flush-left for Grid pane headers. */
  variant?: "tile" | "header";
  className?: string;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(terminal.customTitle ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) setDraft(terminal.customTitle ?? "");
  }, [editing, terminal.customTitle]);

  const startEdit = useCallback(() => {
    setDraft(terminal.customTitle ?? "");
    setEditing(true);
  }, [terminal.customTitle]);

  const save = useCallback(() => {
    updateTerminalCustomTitleInScene(projectId, worktreeId, terminal.id, draft);
    setEditing(false);
  }, [draft, projectId, terminal.id, worktreeId]);

  useEffect(() => {
    if (!editing) return;
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [editing]);

  useEffect(() => {
    if (!listenForRename) return;
    const handler = (e: Event) => {
      if ((e as CustomEvent).detail === terminal.id) startEdit();
    };
    window.addEventListener("feynest:focus-custom-title", handler);
    return () => window.removeEventListener("feynest:focus-custom-title", handler);
  }, [listenForRename, startEdit, terminal.id]);

  const requestEdit = () => {
    if (beforeEdit?.()) return;
    startEdit();
  };

  const isHeader = variant === "header";
  const starButton = (
    <button
      type="button"
      className={
        isHeader
          ? `shrink-0 rounded p-0.5 transition-opacity duration-quick ${
              terminal.starred
                ? "inline-flex text-[var(--status-warn)] opacity-100 hover:brightness-110"
                : "hidden text-[var(--text-muted)] group-hover/namebox:inline-flex focus-visible:inline-flex hover:text-[var(--status-warn)]"
            }`
          : `shrink-0 rounded p-0.5 transition-opacity duration-quick ${
              terminal.starred
                ? "text-[var(--amber)] opacity-100 hover:brightness-110"
                : "text-[var(--text-muted)] opacity-0 group-hover/namebox:opacity-100 focus-visible:opacity-100 hover:text-[var(--amber)]"
            }`
      }
      data-pinned={terminal.starred ? "true" : undefined}
      title={terminal.starred ? t.terminal_unstar : t.terminal_star}
      aria-pressed={!!terminal.starred}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        toggleTerminalStarredInScene(projectId, worktreeId, terminal.id);
      }}
    >
      <svg width={isHeader ? 11 : 10} height={isHeader ? 11 : 10} viewBox="0 0 10 10" fill="none" aria-hidden="true">
        <path
          d="M5 1.2l1.05 2.13 2.35.34-1.7 1.66.4 2.35L5 6.58 2.9 7.68l.4-2.35L1.6 3.67l2.35-.34L5 1.2z"
          fill={terminal.starred ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth="1"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );

  return (
    <div
      className={`tc-tile-title-editable group/namebox nodrag min-w-0 transition-colors duration-quick ${
        isHeader
          ? `h-[22px] w-full rounded-[6px] text-[13.5px] font-semibold tracking-[-0.01em] ${
              editing
                ? "border border-[var(--focus-ring)] bg-[var(--surface-inset)] px-1.5 text-[var(--text-primary)]"
                : "border border-transparent bg-transparent text-[var(--text-primary)]"
            }`
          : `h-6 flex-1 rounded-md border px-1.5 text-[12px] ${
              editing
                ? "border-[var(--accent)]/60 bg-[var(--surface)] text-[var(--text-primary)]"
                : "border-transparent bg-transparent text-[var(--text-primary)] hover:border-[var(--border)] hover:bg-[var(--surface-hover)]/60"
            }`
      } ${className}`}
      style={isHeader ? undefined : { fontFamily: '"Geist Mono", monospace' }}
      title={terminal.customTitle || name || t.terminal_custom_title_placeholder}
      data-testid="terminal-name-box"
      onPointerDown={editing ? (e) => e.stopPropagation() : undefined}
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        requestEdit();
      }}
    >
      <div className={`flex h-full items-center min-w-0 ${isHeader ? "gap-1" : "gap-1.5"}`}>
        {(!isHeader || terminal.starred) && starButton}
        {editing ? (
          <input
            ref={inputRef}
            className="min-w-0 flex-1 bg-transparent outline-none leading-[20px] text-[var(--text-primary)]"
            value={draft}
            placeholder={t.terminal_custom_title_placeholder}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              } else if (e.key === "Escape") {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
        ) : summarizing ? (
          <span className="min-w-0 flex-1 truncate leading-[20px] animate-pulse text-[var(--text-muted)]">
            {summarizingText ?? t.summary_in_progress}
          </span>
        ) : (
          <>
            <span className={`min-w-0 truncate ${isHeader ? "leading-[20px]" : "flex-1 leading-[22px]"}`}>
              {terminal.customTitle || name || t.terminal_custom_title_placeholder}
            </span>
            {isHeader && !terminal.starred && starButton}
            <button
              type="button"
              className={
                isHeader
                  ? "hidden shrink-0 rounded p-0.5 text-[var(--text-muted)] transition-colors duration-quick group-hover/namebox:inline-flex focus-visible:inline-flex hover:bg-[var(--fill-hover)] hover:text-[var(--text-primary)]"
                  : "shrink-0 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition-opacity duration-quick group-hover/namebox:opacity-100 focus-visible:opacity-100 hover:bg-[var(--border)] hover:text-[var(--text-primary)]"
              }
              title={t.terminal_custom_title_placeholder}
              aria-label={t.terminal_custom_title_placeholder}
              onMouseDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                requestEdit();
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
                <path
                  d="M1.6 8.4 L7.2 2.8 L8.5 4.1 L2.9 9.7 Z"
                  stroke="currentColor"
                  strokeWidth="1"
                  strokeLinejoin="round"
                  transform="translate(-0.3 -1.2)"
                />
              </svg>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
