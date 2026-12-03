import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronRight, History, Pause, Play, Sparkles, X } from "lucide-react";
import type { HistoryDetail, HistoryItem, HistorySnapshot } from "../../../shared/history";
import type { MemoryScope } from "../../../shared/memory";
import { terminalName } from "../../actions/terminalLookup";
import { openTask } from "../../tasks/taskActions";
import { useT } from "../../i18n/useT";
import { historyDay, historyMatches, historyTime, type HistoryFilter } from "./historyModel";
import { Btn, Empty } from "./parts";
import { usePanel } from "./panelContext";
import "./history.css";

type HistoryWords = ReturnType<typeof useT>["mp"]["hv"];

function learningText(item: HistoryItem, w: HistoryWords): string {
  const bits = [item.learning.waiting > 0 ? w.suggestions(item.learning.waiting) : "", item.learning.saved > 0 ? w.saved(item.learning.saved) : ""].filter(Boolean);
  return bits.join(" · ") || (item.learning.state === "reviewed" ? w.reviewedNone : item.learning.state === "unreviewed" ? w.pending : w.unknown);
}

export function HistoryTimeline({ detail, empty, focusRef, renderEvent }: { detail: HistoryDetail; empty: string; focusRef?: string | null; renderEvent?: (event: HistoryDetail["timeline"][number]) => ReactNode }) {
  const words = useT().mp;
  const actorName = (actor: string) => actor === "user" || actor === "you" ? words.learned.you : actor === "system" || actor === "tacit" ? "Tacit" : actor.startsWith("terminal:") ? terminalName(actor.slice(9)) ?? words.learned.someone : actor;
  return detail.timeline.length ? <ol className="mh-timeline">{detail.timeline.map((event, i) => <li key={`${event.at}:${i}`} data-ref={event.ref} data-source={!!focusRef && event.ref === focusRef || undefined}>
    <time dateTime={event.at}>{historyTime(event.at)}</time>
    <div>{renderEvent?.(event) ?? <>{event.actor && <b>{actorName(event.actor)}: </b>}{event.text}</>}</div>
  </li>)}</ol> : <p className="mp-hint">{empty}</p>;
}

export function useHistoryDetail(workdeskId: string | null, id: string | null, revision = 0) {
  const [detail, setDetail] = useState<HistoryDetail | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const detailKey = useRef("");
  useEffect(() => {
    let alive = true;
    const key = `${workdeskId}|${id}`;
    if (detailKey.current !== key) { setDetail(null); setLoading(!!id && !!workdeskId); detailKey.current = key; }
    setError(false);
    if (!id || !workdeskId) return;
    const api = window.tacit?.history;
    if (!api) { setLoading(false); setError(true); return; }
    void api.detail(workdeskId, id).then(next => { if (alive) { setDetail(next); setLoading(false); } }).catch(() => { if (alive) { setError(true); setLoading(false); } });
    return () => { alive = false; };
  }, [workdeskId, id, revision]);
  return { detail, error, loading };
}

/** Real history data lives outside the four note scopes; it never masquerades as saved memory. */
export function HistoryView({ workdeskId, query, focusId, focusNonce, focusRef, onNote }: { workdeskId: string | null; query: string; focusId: string | null; focusNonce: number; focusRef?: string | null; onNote: (path: string, scope: MemoryScope, place?: { folder: string | null; worktree: string | null }) => void }) {
  const { w: words, placeName } = usePanel();
  const w = words.hv;
  const [snapshot, setSnapshot] = useState<HistorySnapshot | null>(null);
  const [error, setError] = useState(false);
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [selected, setSelected] = useState<string | null>(focusId);
  const [opened, setOpened] = useState(!!focusId);
  const rowTrigger = useRef<HTMLButtonElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const historyHeading = useRef<HTMLHeadingElement>(null);
  const closeReader = () => { setOpened(false); rowTrigger.current?.focus(); };
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const [forgetting, setForgetting] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const forgetTrigger = useRef<HTMLButtonElement>(null);
  const reload = useCallback(() => {
    const current = ++generation.current;
    if (!workdeskId || !window.tacit?.history) { setError(true); return; }
    void window.tacit.history.list(workdeskId).then(next => {
      if (generation.current !== current) return;
      setSnapshot(next); setError(false); setRevision(n => n + 1);
      setSelected(old => old ?? next.items[0]?.id ?? null);
    }).catch(() => { if (generation.current === current) setError(true); });
  }, [workdeskId]);
  useEffect(() => {
    setSnapshot(null); setSelected(focusId); setOpened(!!focusId); setActionError(""); reload();
    const interval = window.setInterval(reload, 15_000);
    let taskRefresh: number | undefined;
    const offTasks = window.tacit?.tasks?.subscribe?.(event => {
      const desk = event.type === "changed" ? event.task.workdesk : event.workdesk;
      if (desk !== workdeskId) return;
      window.clearTimeout(taskRefresh);
      taskRefresh = window.setTimeout(reload, 250);
    });
    const offHistory = window.tacit?.history?.onChanged?.(reload);
    const offA = window.tacit?.memory?.onStoreChanged?.(reload);
    const offB = window.tacit?.curator?.onChanged?.(reload);
    return () => { ++generation.current; window.clearInterval(interval); offA?.(); offB?.(); offHistory?.(); offTasks?.(); window.clearTimeout(taskRefresh); };
    // Focus requests have a separate effect, so they do not restart polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload]);
  useEffect(() => { if (focusId) { setSelected(focusId); setOpened(true); } }, [focusId, focusNonce]);
  const { detail, error: detailError, loading } = useHistoryDetail(workdeskId, selected, revision);
  const reader = useRef<HTMLElement>(null);
  useEffect(() => {
    if (opened && closeButton.current?.getClientRects().length) closeButton.current.focus();
  }, [opened, selected]);
  useEffect(() => { reader.current?.scrollTo({top:0}); setForgetting(false); }, [selected]);
  useEffect(() => {
    if (!focusRef || !detail) return;
    const cited = Array.from(reader.current?.querySelectorAll<HTMLElement>("[data-ref]") ?? []).find(el => el.dataset.ref === focusRef);
    cited?.scrollIntoView({block:"center"});
  }, [detail, focusRef]);
  useEffect(() => {
    if (forgetting) dialog.current?.showModal(); else dialog.current?.close();
  }, [forgetting]);
  const change = async (fn: () => Promise<unknown>, done?: () => void) => {
    if (busy) return;
    setBusy(true); setActionError("");
    try { const result = await fn(); if (result && typeof result === "object" && "ok" in result && result.ok === false) { setActionError("reason" in result && typeof result.reason === "string" ? result.reason : w.actionFailed); return; } done?.(); reload(); } catch { setActionError(w.actionFailed); }
    finally { setBusy(false); }
  };
  const filtered = snapshot?.items.filter(item => historyMatches(item, query, filter)) ?? [];
  const days = [...new Set(filtered.map(item => historyDay(item.startedAt)))];
  const dayName = (day: string) => day === "today" ? w.today : day === "yesterday" ? w.yesterday : day;
  const forget = () => {
    if (!workdeskId || !detail) return;
    void change(() => window.tacit.history.forget(workdeskId, detail.id), () => { setForgetting(false); setSelected(null); setOpened(false); historyHeading.current?.focus(); });
  };
  return <>
    <main className="mp-content mh-content" aria-label={w.title}>
      <div className="mp-lhead"><div><div className="mp-crumb">{placeName.workdesk} / {w.title}</div><h2 ref={historyHeading} tabIndex={-1}>{w.heading}</h2><p>{w.lead}</p></div></div>
      {snapshot && <>
        <div className="mh-record" data-paused={snapshot.paused || undefined}>
          <span className="mh-led" aria-hidden="true" />
          <div className="mh-record-name"><b>{snapshot.paused ? w.paused : w.recording}</b><small>{snapshot.paused ? w.pausedHint : w.recordingHint}</small></div>
          <Btn tone="quiet" size="sm" aria-expanded={help} onClick={() => setHelp(v => !v)}>{w.recordingHelp}</Btn>
          <Btn size="sm" disabled={busy || !workdeskId} onClick={() => workdeskId && void change(() => window.tacit.history.setPaused(workdeskId, !snapshot.paused))}>{snapshot.paused ? <Play size={13} /> : <Pause size={13} />}{snapshot.paused ? w.resume : w.pause}</Btn>
        </div>
        {help && <div className="mh-record-help"><p>{w.recordingBody}</p><p>{w.privacyBody}</p><p>{w.forgetKept}</p></div>}
      </>}
      {snapshot && "truncated" in snapshot && snapshot.truncated === true && <p className="mp-hint mh-list-limit">{w.limited(snapshot.items.length)}</p>}
      {actionError && <p className="mp-bad" role="alert">{actionError}</p>}
      <div className="mh-filters" aria-label={w.title}>{([['all',w.all],['waiting',w.waiting],['gaps',w.gaps]] as const).map(([key,label]) => <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}<span>{w.thisDesk}</span></div>
      {error ? <Empty title={w.unavailable} body=""><Btn onClick={reload}>{w.retry}</Btn></Empty> : !snapshot ? <p className="mp-hint" role="status">{w.loading}</p> : !snapshot.items.length ? <Empty title={w.empty} body={w.emptyHint} icon={<History size={22} />} /> : !filtered.length ? <Empty title={w.noMatch} body={w.noMatchHint} /> : days.map(day => <section className="mh-day" key={day} aria-label={dayName(day)}><h3>{dayName(day)}</h3><div className="mh-rows">{filtered.filter(item => historyDay(item.startedAt) === day).map(item => <button type="button" className="mh-row" key={item.id} aria-pressed={selected === item.id} onClick={event => { rowTrigger.current = event.currentTarget; setSelected(item.id); setOpened(true); }}>
        <time dateTime={item.startedAt}>{historyTime(item.startedAt)}</time><span className="mh-row-body"><strong>{item.title || w.untitled}</strong><span className="mh-row-meta"><span>{item.task ? w.task(item.task.n) : w.conversation}</span>{item.agents.length > 0 && <span>{item.agents.join(', ')}</span>}</span><span className="mh-result" data-waiting={item.learning.waiting > 0 || undefined} data-saved={item.learning.saved > 0 || undefined}>{item.learning.waiting > 0 ? <Sparkles size={12} /> : item.learning.saved > 0 ? <Check size={12} /> : <History size={12} />}{learningText(item,w)}</span>{item.gaps.length > 0 && <span className="mh-gap">{w.incomplete}</span>}</span>
      </button>)}</div></section>)}
    </main>
    <aside ref={reader} className="mp-reader mh-reader" data-open={opened || undefined} aria-label={w.taskTimeline} onKeyDown={e => { if (e.key === 'Escape' && !forgetting) { e.stopPropagation(); closeReader(); } }}>
      <button type="button" ref={closeButton} className="mp-x mh-close" onClick={closeReader} aria-label={w.close}><X size={15} /></button>
      {loading ? <p className="mp-hint" role="status">{w.loading}</p> : detailError ? <Empty title={w.unavailable} body=""><Btn onClick={reload}>{w.retry}</Btn></Empty> : !detail ? <Empty title={w.readerEmpty} body={w.readerHint} icon={<History size={22} />} /> : <>
        <div className="mp-crumb">{detail.task ? w.task(detail.task.n) : w.run} / {historyTime(detail.startedAt)}</div><h2>{detail.title || w.untitled}</h2>{detail.summary && <p className="mh-summary">{detail.summary}</p>}
        <div className="mh-outcome"><b>{learningText(detail,w)}</b>{detail.learning.state === 'unreviewed' && <p>{w.pendingHint}</p>}</div>
        {detail.notes.length > 0 && <section className="mh-note-links" aria-label={w.notes}><h3>{w.notes}</h3>{detail.notes.map(note => <button type="button" key={`${note.scope}:${note.name}`} onClick={() => onNote(note.filePath,note.scope,note.place)}><b>{note.title}</b><small>{words.layer[note.scope]} {note.state === 'waiting' ? `· ${w.waiting}` : ''}<ChevronRight size={12} /></small></button>)}</section>}
        <h3>{w.moments}</h3><HistoryTimeline detail={detail} empty={w.noTimeline} focusRef={focusRef} />
        {detail.gaps.length > 0 && <div className="mh-evidence-gaps"><h3>{w.incomplete}</h3><p>{w.missingHint}</p><ul>{detail.gaps.map((gap,i) => <li key={i}>{gap}</li>)}</ul></div>}
        <details className="mh-raw"><summary>{w.details}</summary><pre>{JSON.stringify(detail.raw,null,2)}</pre></details>
        <div className="mh-reader-actions">{detail.task && <Btn onClick={() => openTask(detail.task!.id)}>{w.openTask}</Btn>}<Btn tone="danger" disabled={busy} onClick={e => { forgetTrigger.current = e.currentTarget; setForgetting(true); }}>{w.forget}</Btn></div>
      </>}
      <dialog ref={dialog} className="mh-forget" aria-label={w.forgetTitle} onCancel={() => setForgetting(false)} onClose={() => { setForgetting(false); forgetTrigger.current?.focus(); }}><h2>{w.forgetTitle}</h2><p>{w.forgetBody}</p><p>{w.forgetKept}</p>{actionError && <p role="alert">{actionError}</p>}<footer><Btn tone="quiet" disabled={busy} onClick={() => setForgetting(false)}>{words.cancel}</Btn><Btn tone="solid-danger" disabled={busy} onClick={forget}>{w.forget}</Btn></footer></dialog>
    </aside>
  </>;
}
