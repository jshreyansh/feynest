import { useState, type DragEvent } from "react";
import { Play } from "lucide-react";
import { useT } from "../i18n/useT";
import type { Task } from "../types";
import type { TaskFile } from "../../shared/task";
import type { ChatAttachResult } from "../../shared/chat-events";
import { attachChatFiles, pickChatAttachments } from "../actions/managerChatMode";
import { useNotificationStore } from "../stores/notificationStore";
import { AttachmentTile, PaperclipIcon } from "../toolbar/chat/Attachments";
import { addTaskFiles, quickLookTaskFile, removeTaskFile, taskFileUrl } from "./taskActions";

/**
 * A task's files (T-4): what was attached when it was made, in its message
 * box, or here. They're attached as a chat message's are (the chat's own
 * attachment pieces), then kept with the task; each shows with its picture
 * and opens in the chat's viewer or Quick Look.
 */

const notify = (error: unknown) => useNotificationStore.getState().notify("warn", error instanceof Error ? error.message : String(error));

/** What a drop over a box carries: files from Finder, or paths from Feynest's Files panel. */
export function takesFiles(e: DragEvent): boolean {
  const types = e.dataTransfer.types;
  return types.includes("Files") || types.includes("application/x-feynest-file");
}
export function droppedFiles(e: DragEvent): Promise<ChatAttachResult> {
  const fromPanel = e.dataTransfer.getData("application/x-feynest-file");
  return fromPanel ? attachChatFiles({ paths: fromPanel.split("\n").filter(Boolean) }) : attachChatFiles(Array.from(e.dataTransfer.files));
}

function shown(task: Pick<Task, "workdesk" | "id">, f: TaskFile) {
  return {
    attachment: { id: f.id, name: f.name, kind: f.kind, ...(f.preview || f.kind === "image" ? { preview: taskFileUrl(task, f.id, true) } : {}) },
    source: { url: taskFileUrl(task, f.id), quickLook: () => quickLookTaskFile(task, f.id) },
  };
}

/** One of the task's files, as the chat shows an attachment. */
export function TaskFileTile({ task, file, removable }: { task: Task; file: TaskFile; removable?: boolean }) {
  const { attachment, source } = shown(task, file);
  return <AttachmentTile attachment={attachment} source={source} onRemove={removable ? () => void removeTaskFile(task, file.id) : undefined} />;
}

/** What shows a Done when line, small: it opens as the task's other files do. */
export function ProofThumb({ task, file }: { task: Task; file: TaskFile }) {
  const t = useT();
  const { source } = shown(task, file);
  return (
    <button type="button" className="tc-tk-proof-thumb" title={file.name} aria-label={t.tb.showsProof(file.name)} onClick={() => void source.quickLook().catch(notify)}>
      {file.preview || file.kind === "image" ? <img src={taskFileUrl(task, file.id, true)} alt="" draggable={false} /> : <Play size={14} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  );
}

/** The files a message came with. */
export function MessageFiles({ task, ids, mine }: { task: Task; ids: readonly string[] | undefined; mine: boolean }) {
  const files = (ids ?? []).map((id) => task.files.find((f) => f.id === id)).filter((f): f is TaskFile => !!f);
  if (files.length === 0) return null;
  return (
    <div className={`flex max-w-[86%] flex-wrap gap-2 ${mine ? "justify-end" : ""}`}>
      {files.map((f) => (
        <TaskFileTile key={f.id} task={task} file={f} />
      ))}
    </div>
  );
}

/** The Files section: every file on the task, with a way to attach more or drop them on it. */
export function FilesSection({ task }: { task: Task }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const attach = (pending: Promise<ChatAttachResult>) => {
    setBusy(true);
    pending
      .then(async (result) => {
        if (result.errors.length) notify(result.errors.join("\n"));
        if (result.attachments.length) await addTaskFiles(task, result.attachments.map((a) => a.id));
      })
      .catch(notify)
      .finally(() => setBusy(false));
  };
  return (
    <section
      aria-label={t.tb.filesTitle}
      className="tc-tk-section tc-tk-files"
      data-dragging={dragging || undefined}
      onDragOver={(e) => {
        if (!takesFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!takesFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        attach(droppedFiles(e));
      }}
    >
      <header>
        <h3>{t.tb.filesTitle}</h3>
        <button type="button" className="tc-tk-btn tc-tk-quiet" disabled={busy} onClick={() => attach(pickChatAttachments(""))}>
          <PaperclipIcon size={13} />
          {t.tb.filesAdd}
        </button>
      </header>
      {task.files.length > 0 ? (
        <div className="flex flex-wrap gap-2 pt-1.5">
          {task.files.map((f) => (
            <TaskFileTile key={f.id} task={task} file={f} removable />
          ))}
        </div>
      ) : (
        <p className="text-[13px] text-[var(--text-metadata)]">{dragging ? t.tb.filesDrop : t.tb.filesHint}</p>
      )}
    </section>
  );
}
