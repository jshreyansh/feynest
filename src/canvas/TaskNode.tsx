import { useCallback } from "react";
import { Maximize2 } from "lucide-react";
import { type NodeProps } from "@xyflow/react";
import { useTaskCanvasRequests } from "../attention/waiting";
import { shownColumn } from "../attention/waitingCount";
import { activateTaskInScene } from "../actions/sceneSelectionActions";
import { useT } from "../i18n/useT";
import { useRecordPlaceStore } from "../stores/recordPlaceStore";
import { useSelectionStore } from "../stores/selectionStore";
import { openTask, takeOffCanvas } from "../tasks/taskActions";
import { Dot, PriorityMark, TaskBody, TaskHead } from "../tasks/TaskCard";
import { useTask } from "../tasks/taskStore";
import { TASK_TILE } from "../tasks/taskWords";
import { openNodeFullScreen } from "../workdesk/workdeskModeSwitch";
import type { TaskFlowNode } from "./nodeProjection";
import { TileFarLabel, TileMoveSurface, useZoomedOut } from "./TileFarChrome";
import { TileResizer } from "./TileResizer";
import "../tasks/tasks.css";

/** As a selected browser shows. */
const SELECTED_OUTLINE = { outline: "2px solid var(--accent)", outlineOffset: -2 } as const;
const MIN = { w: 220, h: 120 };

/**
 * A task on the canvas. Plain DOM in React Flow's own node tree: the header
 * drags, the rest is for working in.
 */
export function TaskNode({ data, width }: NodeProps<TaskFlowNode>) {
  const t = useT();
  const far = useZoomedOut();
  const task = useTask(data.taskId);
  const selected = useSelectionStore((s) => s.selectedItems.some((i) => i.type === "task" && i.taskId === data.taskId));
  const onResizeEnd = useCallback(
    (_event: unknown, p: { x: number; y: number; width: number; height: number }) =>
      // From the top or left edge the position moves too.
      useRecordPlaceStore.getState().place(data.taskId, { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) }),
    [data.taskId],
  );
  // In Needs you while a drawing its agent asked to change waits on it.
  const drawings = useTaskCanvasRequests(task);
  if (!task) return null;
  const column = shownColumn(task, drawings.length > 0);
  const w = width ?? TASK_TILE.w;
  const openFull = () => openNodeFullScreen({ kind: "task", id: task.id });
  const activate = () => {
    if (!selected) activateTaskInScene(task.id);
  };
  return (
    <>
      <TileResizer minWidth={MIN.w} minHeight={MIN.h} onResizeEnd={onResizeEnd} />
      {far && (
        <>
          <TileFarLabel width={w} title={task.title} onOpen={openFull} onFullScreen={openFull} />
          <TileMoveSurface onOpen={openFull} />
        </>
      )}
      <div
        data-record-node={`note:${task.id}`}
        // A wire being dragged can end here (src/canvas/ConnectionLayer.tsx).
        data-connect-kind="note"
        data-connect-id={task.id}
        className="tc-tk-tile"
        data-column={column}
        style={{
          borderRadius: "var(--radius-tile)",
          cornerShape: "squircle",
          boxShadow: "var(--shadow-elev-1)",
          ...(selected ? SELECTED_OUTLINE : {}),
        } as React.CSSProperties}
        // Pressing anywhere in it is being on this task, as with a browser.
        onMouseDownCapture={activate}
        onFocus={activate}
        onMouseEnter={() => window.dispatchEvent(new CustomEvent("feynest:node-hover", { detail: { kind: "note", id: task.id } }))}
        onMouseLeave={() => window.dispatchEvent(new CustomEvent("feynest:node-hover", { detail: null }))}
      >
        <div
          className="@container flex h-[var(--tile-header-height)] flex-none items-center gap-1.5 border-b border-[var(--divider)] px-3"
          data-scene-box-select-block
          onDoubleClick={(e) => {
            e.stopPropagation();
            openFull();
          }}
        >
          <Dot column={column} />
          <span className="tc-tk-id shrink-0 whitespace-nowrap">{`T-${task.n}`}</span>
          <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--text-metadata)] @max-[210px]:hidden">{t.tb.columns[column]}</span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
          <PriorityMark priority={task.priority} />
          <button
            type="button"
            className="nodrag tc-tk-icon shrink-0"
            data-small="true"
            data-tile-fullscreen=""
            aria-label={t.tile_open_full_screen}
            title={t.tile_open_full_screen_hint}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openFull();
            }}
          >
            <Maximize2 size={10} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <button type="button" className="nodrag tc-tk-icon shrink-0" data-small="true" aria-label={t.tb.takeOffCanvas} title={t.tb.takeOffCanvas} onMouseDown={(e) => e.stopPropagation()} onClick={() => takeOffCanvas(task.id)}>
            <svg width="10" height="10" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
          </span>
        </div>
        <div className="nodrag nowheel flex min-h-0 flex-1 flex-col overflow-y-auto" data-scene-box-select-block>
          <button type="button" className="tc-tk-tile-title" onClick={() => openTask(task.id)}>
            <TaskHead task={task} id={false} />
          </button>
          <TaskBody task={task} />
        </div>
      </div>
    </>
  );
}
