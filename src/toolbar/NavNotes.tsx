import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { addNote } from "../actions/dockActions";
import { focusCanvasNode } from "../board/canvasGuide";
import { openNote } from "../board/notes";
import { ContextMenu } from "../components/ContextMenu";
import { useT } from "../i18n/useT";
import { useBoardStore } from "../stores/boardStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import {
  buildNavNotes,
  detectTouchedNoteIds,
  extractNavNotes,
  formatNoteAge,
  loadPinnedNotes,
  loadSettledNotes,
  loadTouchedNotes,
  savePinnedNotes,
  saveSettledNotes,
  saveTouchedNotes,
  settleNote,
  settleNotes,
  togglePinnedNote,
  touchNote,
  touchNotes,
  unsettleNote,
  unsettleNotes,
  type NavNoteEntry,
  type NavNoteItem,
  type NavNoteStack,
} from "./navNotesModel";

type TouchListener = (workdeskId: string, ids: readonly string[], now: number) => void;
const touchListeners = new Set<TouchListener>();
let trackerInstalled = false;

function recordTouchedIds(workdeskId: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const now = Date.now();
  const next = touchNotes(loadTouchedNotes(workdeskId), ids, now);
  saveTouchedNotes(workdeskId, next);
  for (const listener of touchListeners) listener(workdeskId, ids, now);
}

/**
 * Keeps the renderer-side `touchedAt` map updated whenever a note is added,
 * edited, or opened anywhere in the app (canvas, note page, grid, or nav)
 * without changing the board schema.
 */
function ensureNoteTouchTracker(): void {
  if (trackerInstalled) return;
  trackerInstalled = true;

  let prevWorkdeskId = useCanvasRegistryStore.getState().activeCanvasId;
  let prevStickies = new Map<string, string>();
  for (const el of useBoardStore.getState().elements) {
    if (el.type === "sticky") prevStickies.set(el.id, el.text);
  }

  useBoardStore.subscribe((state) => {
    const workdeskId = useCanvasRegistryStore.getState().activeCanvasId;
    if (workdeskId !== prevWorkdeskId) {
      prevWorkdeskId = workdeskId;
      prevStickies = new Map<string, string>();
      for (const el of state.elements) {
        if (el.type === "sticky") prevStickies.set(el.id, el.text);
      }
      return;
    }
    const { touchedIds, nextStickies } = detectTouchedNoteIds(
      prevStickies,
      state.elements,
      state.bornAt,
    );
    prevStickies = nextStickies;
    if (touchedIds.length > 0) recordTouchedIds(workdeskId, touchedIds);
  });

  let prevCanvasNoteId =
    useCanvasPageStore.getState().page === "note" ? useCanvasPageStore.getState().noteId : null;
  useCanvasPageStore.subscribe((state) => {
    const nextId = state.page === "note" ? state.noteId : null;
    if (nextId && nextId !== prevCanvasNoteId) {
      recordTouchedIds(useCanvasRegistryStore.getState().activeCanvasId, [nextId]);
    }
    prevCanvasNoteId = nextId;
  });

  let prevGridNoteId = (() => {
    const open = useWorkdeskViewStore.getState().openNode;
    return open?.kind === "note" ? open.id : null;
  })();
  useWorkdeskViewStore.subscribe((state) => {
    const nextId = state.openNode?.kind === "note" ? state.openNode.id : null;
    if (nextId && nextId !== prevGridNoteId) {
      recordTouchedIds(useCanvasRegistryStore.getState().activeCanvasId, [nextId]);
    }
    prevGridNoteId = nextId;
  });
}

type NoteContextTarget =
  | { kind: "note"; x: number; y: number; note: NavNoteItem }
  | { kind: "stack"; x: number; y: number; stack: NavNoteStack };

function NoteGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
      <path d="M5 6h6M5 9h4" />
    </svg>
  );
}

function PinGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="currentColor"
      className="text-[var(--amber)]"
      aria-hidden="true"
    >
      <path d="M10 1.5 14.5 6l-2 .5-3 3 .5 3-1.5 1.5-3-3-3.5 3.5-.5-.5L5 10.5l-3-3L3.5 6l3 .5 3-3z" />
    </svg>
  );
}

function StackGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="2.5" y="4.5" width="8.5" height="9" rx="1.6" />
      <path d="M5 4.5V3.4A1.4 1.4 0 016.4 2h5.7a1.4 1.4 0 011.4 1.4v6.7a1.4 1.4 0 01-1.4 1.4H11" />
    </svg>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      width="9"
      height="9"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 text-[var(--text-muted)] transition-transform duration-quick ${open ? "" : "-rotate-90"}`}
    >
      <path d="M4 6l4 4 4-4" />
    </svg>
  );
}

function TargetGlyph() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5" />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </svg>
  );
}

export function NavNotes() {
  const t = useT();
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const elements = useBoardStore((s) => s.elements);
  const canvasNoteId = useCanvasPageStore((s) => (s.page === "note" ? s.noteId : null));
  const gridNoteId = useWorkdeskViewStore((s) =>
    s.mode === "grid" && s.openNode?.kind === "note" ? s.openNode.id : null,
  );
  const selectedNoteId = gridNoteId ?? canvasNoteId;

  const [notesOpen, setNotesOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [expandedStacks, setExpandedStacks] = useState<Set<string>>(() => new Set());
  const [noteMenu, setNoteMenu] = useState<NoteContextTarget | null>(null);

  const [pinnedIds, setPinnedIds] = useState<string[]>(() => loadPinnedNotes(workdeskId));
  const [settled, setSettled] = useState<Record<string, number>>(() => loadSettledNotes(workdeskId));
  const [touchedAt, setTouchedAt] = useState<Record<string, number>>(() =>
    loadTouchedNotes(workdeskId),
  );

  useEffect(() => {
    ensureNoteTouchTracker();
    const onTouched: TouchListener = (wid, ids, now) => {
      if (wid === workdeskId) {
        setTouchedAt((prev) => touchNotes(prev, ids, now));
      }
    };
    touchListeners.add(onTouched);
    return () => {
      touchListeners.delete(onTouched);
    };
  }, [workdeskId]);

  useEffect(() => {
    setPinnedIds(loadPinnedNotes(workdeskId));
    setSettled(loadSettledNotes(workdeskId));
    setTouchedAt(loadTouchedNotes(workdeskId));
    setNotesOpen(false);
    setExpandedStacks(new Set());
    setShowAll(false);
    setNoteMenu(null);
  }, [workdeskId]);

  const extracted = useMemo(
    () => extractNavNotes(elements, t.tb.noteEmpty),
    [elements, t.tb.noteEmpty],
  );

  const view = useMemo(
    () =>
      buildNavNotes({
        notes: extracted.notes,
        sections: extracted.sections,
        pinnedIds,
        settled,
        touchedAt,
        untitledSection: t.nav_notes_untitled_section,
      }),
    [extracted, pinnedIds, settled, touchedAt, t.nav_notes_untitled_section],
  );

  const handleOpenNote = useCallback(
    (id: string) => {
      const now = Date.now();
      setTouchedAt((prev) => {
        const next = touchNote(prev, id, now);
        saveTouchedNotes(workdeskId, next);
        return next;
      });
      openNote(id);
    },
    [workdeskId],
  );

  const handleTogglePin = useCallback(
    (id: string) => {
      setPinnedIds((prev) => {
        const next = togglePinnedNote(prev, id);
        savePinnedNotes(workdeskId, next);
        return next;
      });
      setSettled((prev) => {
        if (!(id in prev)) return prev;
        const next = unsettleNote(prev, id);
        saveSettledNotes(workdeskId, next);
        return next;
      });
    },
    [workdeskId],
  );

  const handleSettleNote = useCallback(
    (id: string) => {
      const now = Date.now();
      setSettled((prev) => {
        const next = settleNote(prev, id, now);
        saveSettledNotes(workdeskId, next);
        return next;
      });
    },
    [workdeskId],
  );

  const handleUnsettleNote = useCallback(
    (id: string) => {
      setSettled((prev) => {
        const next = unsettleNote(prev, id);
        saveSettledNotes(workdeskId, next);
        return next;
      });
    },
    [workdeskId],
  );

  const handleSettleStack = useCallback(
    (stack: NavNoteStack) => {
      const now = Date.now();
      const ids = stack.notes.map((n) => n.id);
      setSettled((prev) => {
        const next = settleNotes(prev, ids, now);
        saveSettledNotes(workdeskId, next);
        return next;
      });
    },
    [workdeskId],
  );

  const handleUnsettleStack = useCallback(
    (stack: NavNoteStack) => {
      const ids = stack.notes.map((n) => n.id);
      setSettled((prev) => {
        const next = unsettleNotes(prev, ids);
        saveSettledNotes(workdeskId, next);
        return next;
      });
    },
    [workdeskId],
  );

  const toggleStack = useCallback((stackKey: string) => {
    setExpandedStacks((prev) => {
      const next = new Set(prev);
      if (next.has(stackKey)) next.delete(stackKey);
      else next.add(stackKey);
      return next;
    });
  }, []);

  const handleAddNote = useCallback(() => {
    const id = addNote();
    const viewStore = useWorkdeskViewStore.getState();
    if (viewStore.mode === "grid") viewStore.setOpenNode({ kind: "note", id });
    setNotesOpen(true);
  }, []);

  if (view.totalCount === 0) return null;

  const renderNoteRow = (note: NavNoteItem, opts: { dim?: boolean } = {}) => {
    const selected = selectedNoteId === note.id;
    const age = formatNoteAge(note.touchedAt);
    const trailingLabel = note.pinned ? t.nav_notes_pinned : age;
    return (
      <div
        key={note.id}
        className="group relative"
        onContextMenu={(e) => {
          e.preventDefault();
          setNoteMenu({ kind: "note", x: e.clientX, y: e.clientY, note });
        }}
      >
        <button
          type="button"
          data-nav-pick=""
          aria-current={selected || undefined}
          title={note.title}
          onClick={() => handleOpenNote(note.id)}
          className={`tc-sq-ctl flex h-7 w-full items-center gap-2.5 px-2 text-left transition-colors duration-instant ${
            selected
              ? "bg-[var(--surface-hover)]"
              : "hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
          }`}
        >
          <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)]">
            {note.pinned ? <PinGlyph /> : <NoteGlyph />}
          </span>
          <span
            className={`min-w-0 flex-1 truncate text-[13px] ${
              opts.dim
                ? "text-[var(--text-muted)]"
                : selected
                  ? "text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)]"
            }`}
          >
            {note.title}
          </span>
          {trailingLabel && (
            <span className="shrink-0 text-[11px] tabular-nums text-[var(--text-muted)] transition-opacity duration-quick group-hover:opacity-0 group-focus-within:opacity-0">
              {trailingLabel}
            </span>
          )}
        </button>
        <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded bg-[var(--surface-hover)] opacity-0 transition-opacity duration-quick group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
          {!note.pinned && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (note.settled) handleUnsettleNote(note.id);
                else handleSettleNote(note.id);
              }}
              className="tc-sq-sm inline-flex h-5 items-center px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
            >
              {note.settled ? t.nav_note_unsettle : t.nav_note_settle}
            </button>
          )}
          <button
            type="button"
            title={t.nav_note_show_on_canvas}
            aria-label={t.nav_note_show_on_canvas_aria(note.title)}
            onClick={(e) => {
              e.stopPropagation();
              focusCanvasNode({ id: note.id, kind: "note", mode: "canvas", callout: note.title });
            }}
            className="tc-sq-sm inline-flex h-5 w-5 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
          >
            <TargetGlyph />
          </button>
        </div>
      </div>
    );
  };

  const renderStackRow = (stack: NavNoteStack, opts: { dim?: boolean; scope: "recent" | "settled" }) => {
    const stackKey = `${opts.scope}:${stack.id}`;
    const open = expandedStacks.has(stackKey);
    const age = formatNoteAge(stack.touchedAt);
    const label = t.nav_notes_stack_row(stack.title, stack.notes.length);
    return (
      <div key={stackKey} className="flex flex-col gap-px">
        <div
          className="group relative"
          onContextMenu={(e) => {
            e.preventDefault();
            setNoteMenu({ kind: "stack", x: e.clientX, y: e.clientY, stack });
          }}
        >
          <button
            type="button"
            aria-expanded={open}
            title={label}
            onClick={() => toggleStack(stackKey)}
            className="tc-sq-ctl flex h-7 w-full items-center gap-2.5 px-2 text-left transition-colors duration-instant hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)]"
          >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)]">
              <StackGlyph />
            </span>
            <span className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden">
              <span
                className={`truncate text-[13px] ${
                  opts.dim ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]"
                }`}
              >
                {stack.title}
              </span>
              <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
                · {t.nav_notes_stack_count(stack.notes.length)}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5 transition-opacity duration-quick group-hover:opacity-0 group-focus-within:opacity-0">
              {age && (
                <span className="text-[11px] tabular-nums text-[var(--text-muted)]">{age}</span>
              )}
              <Chevron open={open} />
            </span>
          </button>
          <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded bg-[var(--surface-hover)] opacity-0 transition-opacity duration-quick group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (stack.settled) handleUnsettleStack(stack);
                else handleSettleStack(stack);
              }}
              className="tc-sq-sm inline-flex h-5 items-center px-1.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--surface)] hover:text-[var(--text-primary)]"
            >
              {stack.settled ? t.nav_note_unsettle : t.nav_note_settle}
            </button>
          </div>
        </div>
        {open && (
          <div className="flex flex-col gap-px pl-[17px]">
            {stack.notes.map((note) => renderNoteRow(note, { dim: opts.dim }))}
          </div>
        )}
      </div>
    );
  };

  const renderEntry = (entry: NavNoteEntry, opts: { dim?: boolean; scope: "recent" | "settled" }) =>
    entry.kind === "stack" ? renderStackRow(entry, opts) : renderNoteRow(entry, { dim: opts.dim });

  return (
    <section aria-label={t.nav_notes} className="mt-3">
      <div className="flex items-center gap-1 pb-1 pl-2 pr-1">
        <button
          type="button"
          onClick={() => setNotesOpen((v) => !v)}
          aria-expanded={notesOpen}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <Chevron open={notesOpen} />
          <span className="tc-eyebrow flex-1">{t.nav_notes}</span>
          <span className="pr-1 text-[11px] tabular-nums text-[var(--text-muted)]">
            {view.totalCount}
          </span>
        </button>
        <button
          type="button"
          onClick={handleAddNote}
          title={t.rl.newNote}
          aria-label={t.rl.newNote}
          className="tc-sq-sm inline-flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
            <path d="M8 3v10M3 8h10" />
          </svg>
        </button>
      </div>
      {notesOpen && (
        <div className="flex flex-col gap-px px-0.5">
          {view.pinned.map((note) => renderNoteRow(note))}
          {view.recent.map((entry) => renderEntry(entry, { scope: "recent" }))}
          {view.settled.length > 0 && (
            <>
              <button
                type="button"
                aria-expanded={showAll}
                onClick={() => setShowAll((v) => !v)}
                className="tc-sq-ctl flex h-7 w-full items-center gap-1.5 px-2 text-left text-[12px] text-[var(--text-muted)] transition-colors duration-instant hover:bg-[color-mix(in_srgb,var(--surface-hover)_60%,transparent)] hover:text-[var(--text-secondary)]"
              >
                <Chevron open={showAll} />
                <span className="truncate">
                  {showAll ? t.nav_notes_show_fewer : t.nav_notes_show_all(view.totalCount)}
                </span>
                <span className="flex-1" />
                <span className="shrink-0 text-[11px] tabular-nums">
                  {t.nav_notes_settled(view.settledNoteCount)}
                </span>
              </button>
              {showAll && (
                <div className="flex flex-col gap-px">
                  {view.settled.map((entry) =>
                    renderEntry(entry, { dim: true, scope: "settled" }),
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
      {noteMenu &&
        createPortal(
          <ContextMenu
            x={noteMenu.x}
            y={noteMenu.y}
            onClose={() => setNoteMenu(null)}
            items={
              noteMenu.kind === "note"
                ? [
                    {
                      label: t.nav_note_open,
                      onClick: () => handleOpenNote(noteMenu.note.id),
                    },
                    {
                      label: t.nav_note_show_on_canvas,
                      onClick: () =>
                        focusCanvasNode({
                          id: noteMenu.note.id,
                          kind: "note",
                          mode: "canvas",
                          callout: noteMenu.note.title,
                        }),
                    },
                    { type: "separator" as const },
                    {
                      label: noteMenu.note.pinned ? t.nav_note_unpin : t.nav_note_pin,
                      onClick: () => handleTogglePin(noteMenu.note.id),
                    },
                    ...(!noteMenu.note.pinned
                      ? [
                          {
                            label: noteMenu.note.settled
                              ? t.nav_note_unsettle
                              : t.nav_note_settle,
                            onClick: () =>
                              noteMenu.note.settled
                                ? handleUnsettleNote(noteMenu.note.id)
                                : handleSettleNote(noteMenu.note.id),
                          },
                        ]
                      : []),
                  ]
                : [
                    {
                      label: t.nav_note_show_on_canvas,
                      onClick: () =>
                        focusCanvasNode({
                          id: noteMenu.stack.id,
                          kind: "section",
                          mode: "canvas",
                          callout: noteMenu.stack.title,
                        }),
                    },
                    {
                      label: noteMenu.stack.settled
                        ? t.nav_note_unsettle_stack
                        : t.nav_note_settle_stack,
                      onClick: () =>
                        noteMenu.stack.settled
                          ? handleUnsettleStack(noteMenu.stack)
                          : handleSettleStack(noteMenu.stack),
                    },
                  ]
            }
          />,
          document.body,
        )}
    </section>
  );
}
