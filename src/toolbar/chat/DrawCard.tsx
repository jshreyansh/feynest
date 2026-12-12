import { useEffect, useState } from "react";
import { showDrawing, undoAgentOp, useAgentOps } from "../../board/agentOps";
import { focusCanvasNode, undoCanvasOrgOp, useCanvasGuideStore } from "../../board/canvasGuide";
import { thumbnailOf } from "../../board/boardForAgents";
import { AskButton } from "../../components/ask/AskCard";
import { useT } from "../../i18n/useT";
import { useBoardStore } from "../../stores/boardStore";
import { useFileTileStore } from "../../stores/fileTileStore";
import type { CanvasToolView } from "./threadMessages";

/** What an agent drew, noted, focused, toured, or organized on the canvas, with 1-click Show / Open / Undo. */
export function DrawCard({ view, running }: { view: CanvasToolView; running: boolean }) {
  const t = useT();
  const op = useAgentOps((s) => s.ops.find((o) => o.id === view.id || (view.kind === "draw" && o.kind === "draw" && o.focus !== null && o.focus === view.id)));
  const orgOp = useCanvasGuideStore((s) => (view.kind === "arrange" || view.kind === "group" ? s.orgOps.find((o) => o.id === view.id) : undefined));
  const id = view.kind === "draw" ? view.id : (view.targetId ?? op?.focus ?? null);
  // The element itself, so the picture is new when it has moved or been renamed.
  const element = useBoardStore((s) => (id ? s.elements.find((e) => e.id === id) : undefined));
  const file = useFileTileStore((s) => (id ? s.tiles[id] : undefined));
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => {
    if (view.kind !== "draw") return;
    if (id && element) setPicture(thumbnailOf(id));
    else if (file) {
      let gone = false;
      window.feynest.fileTiles.inspect(file.path).then(
        (info) => !gone && setPicture(info.ok && info.kind === "image" && info.url ? info.url : null),
        () => !gone && setPicture(null),
      );
      return () => {
        gone = true;
      };
    } else setPicture(null);
  }, [view.kind, id, element, file, op?.undone]);

  const name = view.title || (element?.type === "frame" || element?.type === "section" ? element.title : "");
  const words = running
    ? view.kind === "note"
      ? "Writing note…"
      : view.kind === "focus"
        ? "Locating on canvas…"
        : view.kind === "tour"
          ? "Starting walkthrough…"
          : view.kind === "arrange" || view.kind === "group"
            ? "Organizing canvas…"
            : t.agent_canvas_drawing
    : view.asked
      ? t.agent_canvas_asked
      : {
          draw: name || t.agent_canvas_drew,
          change: t.agent_canvas_changed,
          delete: t.agent_canvas_deleted,
          note: name || "Canvas note",
          focus: `Focused: ${name || "Canvas item"}`,
          tour: name || "Canvas Walkthrough",
          arrange: name || "Organized canvas",
          group: name || "Grouped section",
        }[view.kind];

  const isUndone = op?.undone || orgOp?.undone;
  const showTarget = () => {
    if (view.kind === "draw" || view.kind === "change" || view.kind === "delete") {
      if (id) showDrawing(id);
      return;
    }
    const targetId = view.targetId ?? orgOp?.focusId ?? id;
    if (targetId) {
      focusCanvasNode({ id: targetId, mode: "canvas", callout: view.title || undefined });
    }
  };

  return (
    <div className="my-1.5 overflow-hidden tc-sq-card border border-[var(--border)]">
      {picture && (
        <button type="button" className="block w-full bg-[var(--bg)] p-2" onClick={showTarget} title={t.agent_canvas_show} aria-label={`${t.agent_canvas_show}: ${words}`}>
          <img src={picture} alt="" className="mx-auto max-h-44 max-w-full object-contain" draggable={false} />
        </button>
      )}
      <div className={`flex min-h-[40px] items-center gap-2 px-3 py-1.5 ${picture ? "border-t border-[var(--border)]" : ""}`}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-[var(--text-metadata)]">
          {view.kind === "focus" || view.kind === "tour" ? (
            <>
              <circle cx="8" cy="8" r="5.2" />
              <circle cx="8" cy="8" r="1.5" fill="currentColor" />
            </>
          ) : view.kind === "note" ? (
            <>
              <rect x="2.5" y="2.5" width="11" height="11" rx="2" />
              <path d="M5 6h6M5 9h4" />
            </>
          ) : (
            <path d="M3 13l.8-3.2L11 2.6l2.4 2.4-7.2 7.2zM9.4 4.2l2.4 2.4" />
          )}
        </svg>
        <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text-primary)]">{words}</span>
        {isUndone ? (
          <span className="shrink-0 text-[12px] text-[var(--text-metadata)]">{t.agent_canvas_undone}</span>
        ) : (
          <>
            {op && !running && (
              <AskButton tone="quiet" onClick={() => undoAgentOp(op.id)}>
                {t.agent_canvas_undo}
              </AskButton>
            )}
            {orgOp && !running && (
              <AskButton tone="quiet" onClick={() => undoCanvasOrgOp(orgOp.id)}>
                {t.agent_canvas_undo}
              </AskButton>
            )}
            {view.kind === "note" && id && !running && (
              <AskButton tone="quiet" onClick={() => focusCanvasNode({ id, kind: "note", mode: "open" })}>
                Open
              </AskButton>
            )}
            {((view.kind === "draw" || view.kind === "change" || view.kind === "delete") ? Boolean(id && (element || file)) : Boolean(view.targetId ?? orgOp?.focusId ?? id)) && !running && (
              <AskButton tone="secondary" onClick={showTarget}>
                {t.agent_canvas_show}
              </AskButton>
            )}
          </>
        )}
      </div>
    </div>
  );
}
