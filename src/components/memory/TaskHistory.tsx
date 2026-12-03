import { useState } from "react";
import type { Task } from "../../../shared/task";
import { MessageFiles } from "../../tasks/TaskFiles";
import { useT } from "../../i18n/useT";
import { useMemoryFocus } from "./memoryFocus";
import { openFolderTool, workdeskActivityTool } from "../../actions/folderTools";
import { HistoryTimeline, useHistoryDetail } from "./HistoryView";
import "./history.css";

/** The same scoped history as Memory, kept on the task it belongs to. */
export function TaskHistory({ workdeskId, taskId, taskRevision = 0, task }: { workdeskId: string; taskId: string; taskRevision?: number; task?: Task }) {
  const t = useT();
  const w = t.mp.hv;
  const [revision, setRevision] = useState(0);
  const { detail, error, loading } = useHistoryDetail(workdeskId, `task:${taskId}`, revision + taskRevision);
  const source = () => {
    openFolderTool(workdeskActivityTool(workdeskId));
    useMemoryFocus.getState().showHistory(`task:${taskId}`);
  };
  return <section className="tc-tk-section mh-task-timeline" aria-label={w.taskTimeline}>
    <header><h3>{w.timeline}</h3><button type="button" className="tc-tk-more" onClick={source}>{w.source}</button></header>
    {loading ? <p className="mp-hint">{w.loading}</p> : error ? <button type="button" className="tc-tk-more" onClick={() => setRevision(n => n + 1)}>{w.unavailable} {w.retry}</button> : detail ? <><HistoryTimeline detail={detail} empty={w.noTimeline} renderEvent={event => {
      const message = task?.messages.find(m => event.ref === `task-message:${task.id}:${m.id}`);
      return message && task ? <div className="mh-task-message">
        <b>{message.byName}</b>
        {t.tb.said[message.state] && <span className={message.state === "failed" ? "text-[var(--red)]" : "text-[var(--text-muted)]"}> {t.tb.said[message.state]}</span>}
        <MessageFiles task={task} ids={message.files} mine={message.by === "user"} />
        {message.text && <p>{message.text}</p>}
      </div> : null;
    }} /><details className="mh-raw"><summary>{w.details}</summary><pre>{JSON.stringify(detail.raw,null,2)}</pre></details></> : <p className="mp-hint">{w.noTimeline}</p>}
  </section>;
}
