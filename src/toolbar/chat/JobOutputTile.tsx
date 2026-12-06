import { useEffect, useRef, useState } from "react";
import { Square } from "lucide-react";
import { useManagerChatStore, useManagerTranscript } from "../../stores/managerChatStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { useT } from "../../i18n/useT";
import { lastLines } from "./jobBarModel";

/** A persisted, read-only canvas/tab view. No PTY and no keyboard input. */
export function JobOutputTile({ source }: { source: { terminalId: string; jobId: string } }) {
  const t = useT();
  const transcript = useManagerTranscript(source.terminalId);
  const job = transcript.jobs.find((j) => j.id === source.jobId);
  const [output, setOutput] = useState<string | null>(null);
  const pre = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    let active = true;
    if (!useManagerChatStore.getState().transcripts[source.terminalId]) {
      void window.feynest.chat.snapshot(source.terminalId).then((snapshot) => {
        if (active) useManagerChatStore.getState().hydrate(source.terminalId, snapshot.events);
      }).catch(() => useNotificationStore.getState().notify("warn", t.jobBar.outputGone));
    }
    return () => { active = false; };
  }, [source.terminalId, t]);
  const running = job?.state === "running";
  useEffect(() => {
    let active = true;
    const read = async () => {
      const text = await window.feynest.chat.jobOutput(source.terminalId, source.jobId).catch(() => null);
      if (active) setOutput(text);
    };
    void read();
    const timer = running ? window.setInterval(() => void read(), 1000) : null;
    return () => { active = false; if (timer) window.clearInterval(timer); };
  }, [source.terminalId, source.jobId, running, !!job]);
  useEffect(() => {
    if (pre.current && follow.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [output]);
  const stop = async () => {
    if (!(await window.feynest.chat.stopJob(source.terminalId, source.jobId).catch(() => false)))
      useNotificationStore.getState().notify("warn", t.jobBar.stopFailed);
  };
  return <div className="flex min-h-0 flex-1 flex-col nopan nodrag nowheel" data-job-output>
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] px-3 py-2 text-[11px] text-[var(--text-muted)]">
      <span className="min-w-0 flex-1 truncate">{t.jobBar.readOnly}</span>
      {job?.connectionLost ? <span>{job.connectionLost === "restart" ? t.jobBar.restarted : t.jobBar.disconnected}</span> : job?.cutOff ? <span>{t.jobBar.cutOff}</span> : job?.state === "stopped" ? <span>{t.jobBar.stopped}</span> : null}
      {running && (job.stopping ? <span>{t.jobBar.stopping}</span> : job.canStop ?
        <button type="button" className="tc-job-btn" data-tone="stop" onClick={() => void stop()}><Square size={9} />{t.jobBar.stop}</button> :
        <span>{t.jobBar.cantStop}</span>)}
    </div>
    <pre ref={pre} onScroll={() => { const e = pre.current; if (e) follow.current = e.scrollHeight - e.scrollTop - e.clientHeight < 32; }}
      className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words bg-[var(--bg)] p-3 text-[12px] leading-5 text-[var(--text-secondary)]"
      style={{ fontFamily: '"Geist Mono", ui-monospace, monospace', userSelect: "text" }}>
      {output ? lastLines(output, 2000).join("\n") : job?.connectionLost ? t.jobBar.unknownEnd : !job ? t.jobBar.unavailable : running ? t.jobBar.noOutput : job.summary || t.jobBar.outputGone}
    </pre>
  </div>;
}
