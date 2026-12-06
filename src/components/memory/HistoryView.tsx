import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight, Clock, Folder, GitBranch, History, Monitor, Pause, Play, User, X } from "lucide-react";
import type { HistoryDetail, HistoryItem, HistorySnapshot, HistoryYouSnapshot } from "../../../shared/history";
import type { MemoryScope } from "../../../shared/memory";
import { terminalName } from "../../actions/terminalLookup";
import { openTask } from "../../tasks/taskActions";
import { useT } from "../../i18n/useT";
import { historyDay, historyTime } from "./historyModel";
import { Avatar, Avatars, LearnChip, participantName, StatusPill, StepLine, WhereChip, WhoLine } from "./HistoryParts";
import { Btn, Empty } from "./parts";
import { usePanel } from "./panelContext";
import { duration, HISTORY_FILTERS, inPlace, learnState, locate, passesFilter, placeKey, type FolderInfo, type HistoryFilter, type Place } from "./placesModel";
import "./history.css";

export function HistoryTimeline({ detail, empty, focusRef, renderEvent }: { detail: HistoryDetail; empty: string; focusRef?: string | null; renderEvent?: (event: HistoryDetail["timeline"][number]) => ReactNode }) {
  const words = useT().mp;
  const actorName = (actor: string) => actor === "user" || actor === "you" ? words.learned.you : actor === "system" || actor === "feynest" ? "Feynest" : actor.startsWith("terminal:") ? terminalName(actor.slice(9)) ?? words.learned.someone : actor;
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
    const api = window.feynest?.history;
    if (!api) { setLoading(false); setError(true); return; }
    void api.detail(workdeskId, id).then(next => { if (alive) { setDetail(next); setLoading(false); } }).catch(() => { if (alive) { setError(true); setLoading(false); } });
    return () => { alive = false; };
  }, [workdeskId, id, revision]);
  return { detail, error, loading };
}

/**
 * The workdesk's recorded work, kept fresh: polled, and reloaded when tasks,
 * History, Memory or the curator change. One list serves every place.
 */
export function useHistoryList(workdeskId: string | null) {
  const [snapshot, setSnapshot] = useState<HistorySnapshot | null>(null);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const current = ++generation.current;
    if (!workdeskId || !window.feynest?.history) { setError(true); return; }
    void window.feynest.history.list(workdeskId).then(next => {
      if (generation.current !== current) return;
      setSnapshot(next); setError(false); setRevision(n => n + 1);
    }).catch(() => { if (generation.current === current) setError(true); });
  }, [workdeskId]);
  useEffect(() => {
    setSnapshot(null); reload();
    const interval = window.setInterval(reload, 15_000);
    let taskRefresh: number | undefined;
    const offTasks = window.feynest?.tasks?.subscribe?.(event => {
      const desk = event.type === "changed" ? event.task.workdesk : event.workdesk;
      if (desk !== workdeskId) return;
      window.clearTimeout(taskRefresh);
      taskRefresh = window.setTimeout(reload, 250);
    });
    const offHistory = window.feynest?.history?.onChanged?.(reload);
    const offA = window.feynest?.memory?.onStoreChanged?.(reload);
    const offB = window.feynest?.curator?.onChanged?.(reload);
    return () => { ++generation.current; window.clearInterval(interval); offA?.(); offB?.(); offHistory?.(); offTasks?.(); window.clearTimeout(taskRefresh); };
  }, [reload]);
  return { snapshot, error, reload, revision };
}

/** Where Memory learned about you, across workdesks. Loaded only while it is shown. */
export function useYouHistory(enabled: boolean) {
  const [you, setYou] = useState<HistoryYouSnapshot | null>(null);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const current = ++generation.current;
    const api = window.feynest?.history;
    if (!api?.you) { setError(true); return; }
    void api.you().then(next => { if (generation.current === current) { setYou(next); setError(false); } }).catch(() => { if (generation.current === current) setError(true); });
  }, []);
  useEffect(() => {
    if (!enabled) return;
    reload();
    const offHistory = window.feynest?.history?.onChanged?.(reload);
    const offA = window.feynest?.memory?.onStoreChanged?.(reload);
    const offB = window.feynest?.curator?.onChanged?.(reload);
    return () => { ++generation.current; offHistory?.(); offA?.(); offB?.(); };
  }, [enabled, reload]);
  return { you, error, reload };
}

export interface HistorySelection { id: string; workdesk: string; ref?: string | null; nonce: number }

export interface Shared {
  place: Place;
  placeLabel: string;
  folders: readonly FolderInfo[];
  /** Where the record leaves it out: the place of the terminals it names, if they are open. */
  fallbackOf: (item: HistoryItem) => { folder: string; worktree: string | null } | null;
  onPick: (place: Place) => void;
  workdeskNames: Record<string, string>;
}

/** One session as a card: when, what, who, where, its last steps, how it ended and what Memory learned. */
function HistoryCard({ item, selected, onOpen, shared, currentDesk }: { item: HistoryItem; selected: boolean; onOpen: (el: HTMLElement) => void; shared: Shared; currentDesk: string | null }) {
  const { w } = usePanel();
  const dur = duration(item.startedAt, item.endedAt, item.status === "live" ? Date.now() : undefined);
  const earlier = item.steps.total - item.steps.recent.length;
  const otherDesk = shared.place.kind === "you" ? (item.workdesk === currentDesk ? null : (shared.workdeskNames[item.workdesk] ?? w.pl.otherWorkdesk)) : undefined;
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(e.currentTarget); }
  };
  return (
    <div className="mh-row" role="button" tabIndex={0} aria-pressed={selected} data-id={item.id} onClick={(e) => onOpen(e.currentTarget)} onKeyDown={onKey}>
      <div className="mh-row-when"><time dateTime={item.startedAt}>{historyTime(item.startedAt)}</time>{dur && <small>{dur}</small>}</div>
      <div className="mh-row-body">
        <div className="mh-row-title"><strong>{item.title || w.hv.untitled}</strong>{item.task && <span className="mh-tn">{w.hv.task(item.task.n)}</span>}</div>
        <div className="mh-row-who"><Avatars people={item.participants} /><WhoLine item={item} />
          {shared.place.kind === "you"
            ? <span className="mh-where">{otherDesk ? <span className="mh-where-off"><Monitor size={11} />{otherDesk}</span> : <WhereChip item={item} at={{ kind: "workdesk" }} folders={shared.folders} fallback={shared.fallbackOf(item)} onPick={shared.onPick} />}</span>
            : <WhereChip item={item} at={shared.place} folders={shared.folders} fallback={shared.fallbackOf(item)} onPick={shared.onPick} />}
        </div>
        {item.steps.recent.length > 0 && <ol className="mh-acts">{item.steps.recent.map(step => <StepLine key={step.id} step={step} item={item} />)}</ol>}
        {earlier > 0 && <span className="mh-more">{w.pl.earlier(earlier)}</span>}
      </div>
      <div className="mh-row-side">
        <StatusPill item={item} />
        <span className="mh-side-label">{w.title}</span>
        <LearnChip item={item} />
      </div>
    </div>
  );
}

/** The one-line statement of what this place's History covers. */
function ScopeLine({ shared, worktrees, onFolderHistory }: { shared: Shared; worktrees: number; onFolderHistory: () => void }) {
  const { w } = usePanel();
  const { place, placeLabel } = shared;
  const folder = place.kind === "worktree" ? shared.folders.find(f => f.path === place.folder) : null;
  const icon = place.kind === "you" ? <User size={15} /> : place.kind === "workdesk" ? <Monitor size={15} /> : place.kind === "folder" ? <Folder size={15} /> : <GitBranch size={15} />;
  const text = place.kind === "you" ? w.pl.scope.you : place.kind === "workdesk" ? w.pl.scope.workdesk : place.kind === "folder" ? w.pl.scope.folder(placeLabel, worktrees) : w.pl.scope.worktree;
  const sub = place.kind === "you" ? w.pl.scopeSub.you : place.kind === "workdesk" ? w.pl.scopeSub.workdesk : place.kind === "folder" ? w.pl.scopeSub.folder
    : <>{w.pl.scopeSub.worktreeA}<button type="button" className="mp-link" data-go="folder-history" onClick={onFolderHistory}>{w.pl.folderHistory(folder?.name ?? "")}</button>{w.pl.scopeSub.worktreeB}</>;
  return <div className="mh-scope" data-scope={place.kind}><span className="mh-scope-icon" aria-hidden="true">{icon}</span><div><b>{text}</b><small>{sub}</small></div></div>;
}

/** Recording controls: the workdesk is what is recorded, so they live on its History. */
function RecordBox({ snapshot, workdeskId, busy, change, live }: { snapshot: HistorySnapshot; workdeskId: string | null; busy: boolean; change: (fn: () => Promise<unknown>) => void; live: HistoryItem | null }) {
  const { w: words } = usePanel();
  const w = words.hv;
  const [help, setHelp] = useState(false);
  return <>
    <div className="mh-record" data-paused={snapshot.paused || undefined}>
      <span className="mh-led" aria-hidden="true" />
      <div className="mh-record-name"><b>{snapshot.paused ? w.paused : w.recording}</b><small>{snapshot.paused ? w.pausedHint : live ? words.pl.nowRecording(live.task ? `${w.task(live.task.n)} · ${live.title}` : live.title || w.untitled, historyTime(live.startedAt)) : w.recordingHint}</small></div>
      <Btn tone="quiet" size="sm" aria-expanded={help} onClick={() => setHelp(v => !v)}>{w.recordingHelp}</Btn>
      <Btn size="sm" disabled={busy || !workdeskId} onClick={() => workdeskId && change(() => window.feynest.history.setPaused(workdeskId, !snapshot.paused))}>{snapshot.paused ? <Play size={13} /> : <Pause size={13} />}{snapshot.paused ? w.resume : w.pause}</Btn>
    </div>
    {help && <div className="mh-record-help"><p>{w.recordingBody}</p><p>{w.privacyBody}</p><p>{w.forgetKept}</p></div>}
  </>;
}

/**
 * A place's History tab. The workdesk shows all its recorded work and the
 * recording control; a folder narrows to its worktrees with chips; a
 * worktree shows its branch only; You shows where Memory learned about you,
 * across workdesks. The reader beside it works the same at every level.
 */
export function PlaceHistory({ head, label, shared, workdeskId, list, you, selection, onSelect, onNote }: {
  /** The place's header and tabs, at the top of the scrolling column. */
  head: ReactNode;
  label: string;
  shared: Shared;
  workdeskId: string | null;
  list: ReturnType<typeof useHistoryList>;
  you: ReturnType<typeof useYouHistory>;
  selection: HistorySelection | null;
  onSelect: (sel: HistorySelection | null) => void;
  onNote: (path: string, scope: MemoryScope, place?: { folder: string | null; worktree: string | null }) => void;
}) {
  const { w: words } = usePanel();
  const w = words.hv;
  const { place } = shared;
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [tree, setTree] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const heading = useRef<HTMLDivElement>(null);
  const key = placeKey(place);
  useEffect(() => { setFilter("all"); setTree(null); }, [key]);

  const isYou = place.kind === "you";
  const snapshot = list.snapshot;
  const loaded = isYou ? you.you : snapshot;
  const failed = isYou ? you.error && !you.you : list.error && !snapshot;
  const base = useMemo(() => (isYou ? you.you?.items ?? [] : (snapshot?.items ?? []).filter(item => inPlace(item, place, shared.folders, shared.fallbackOf(item)))), [isYou, you.you, snapshot, place, shared]);
  const folderInfo = place.kind === "folder" ? shared.folders.find(f => f.path === place.folder) ?? null : null;
  const treeCounts = useMemo(() => {
    if (!folderInfo) return [];
    const counts = new Map<string | null, number>();
    for (const item of base) { const at = locate(item, shared.folders, shared.fallbackOf(item)); const k = at?.worktree?.path ?? null; counts.set(k, (counts.get(k) ?? 0) + 1); }
    return [{ path: null as string | null, name: words.pl.mainCheckout, n: counts.get(null) ?? 0 }, ...folderInfo.worktrees.map(t => ({ path: t.path as string | null, name: t.name, n: counts.get(t.path) ?? 0 }))];
  }, [folderInfo, base, shared, words.pl.mainCheckout]);
  // tree: null is every worktree, "" the folder's main checkout, else a linked worktree's path.
  const narrowed = tree === null ? base : base.filter(item => (locate(item, shared.folders, shared.fallbackOf(item))?.worktree?.path ?? "") === tree);
  const filtered = narrowed.filter(item => passesFilter(item, filter));
  const days = [...new Set(filtered.map(item => historyDay(item.startedAt)))];
  const dayName = (day: string) => day === "today" ? w.today : day === "yesterday" ? w.yesterday : day;
  const live = snapshot?.items.find(i => i.status === "live" && i.kind === "run") ?? snapshot?.items.find(i => i.status === "live") ?? null;

  const change = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setActionError("");
    try { const result = await fn(); if (result && typeof result === "object" && "ok" in result && result.ok === false) { setActionError("reason" in result && typeof result.reason === "string" ? result.reason : w.actionFailed); return; } list.reload(); if (isYou) you.reload(); } catch { setActionError(w.actionFailed); }
    finally { setBusy(false); }
  };

  const trigger = useRef<HTMLElement | null>(null);
  const empty = isYou ? { title: words.pl.empty.you, body: words.pl.emptyBody.you }
    : place.kind === "workdesk" ? { title: words.pl.empty.workdesk, body: words.pl.emptyBody.workdesk }
    : { title: words.pl.empty.place(shared.placeLabel), body: place.kind === "folder" ? words.pl.emptyBody.folder : words.pl.emptyBody.worktree };
  const folderOfTree = place.kind === "worktree" ? place.folder : null;

  return <>
    <main className="mp-content" aria-label={label}>
    {head}
    <div ref={heading} tabIndex={-1} className="mh-tab">
      <ScopeLine shared={shared} worktrees={folderInfo?.worktrees.length ?? 0} onFolderHistory={() => folderOfTree && shared.onPick({ kind: "folder", folder: folderOfTree })} />
      {place.kind === "workdesk" && snapshot && <RecordBox snapshot={snapshot} workdeskId={workdeskId} busy={busy} change={fn => void change(fn)} live={live} />}
      {!isYou && snapshot?.truncated === true && <p className="mp-hint mh-list-limit">{w.limited(snapshot.items.length)}</p>}
      {actionError && <p className="mp-bad" role="alert">{actionError}</p>}
      {folderInfo && base.length > 0 && <div className="mh-wtchips" role="group" aria-label={words.pl.worktreeFilter}>
        <span className="mh-wtchips-label">{words.layer.worktree}</span>
        <button type="button" data-tree-all aria-pressed={tree === null} onClick={() => setTree(null)}>{words.pl.all}<span>{base.length}</span></button>
        {treeCounts.filter(c => c.n > 0).map(c => <button type="button" key={c.path ?? "main"} data-tree={c.path ?? ""} aria-pressed={tree === (c.path ?? "")} onClick={() => setTree(c.path ?? "")}>{c.path ? <GitBranch size={11} aria-hidden="true" /> : <Folder size={11} aria-hidden="true" />}{c.name}<span>{c.n}</span></button>)}
        {treeCounts.filter(c => c.n === 0 && c.path).length > 0 && <span className="mh-wtchips-rest">{words.pl.noWorkIn(treeCounts.filter(c => c.n === 0 && c.path).length)}</span>}
      </div>}
      {base.length > 0 && <div className="mh-filters" role="group" aria-label={words.pl.filterLabel}>
        {HISTORY_FILTERS.map(f => { const n = narrowed.filter(i => passesFilter(i, f)).length; return <button type="button" key={f} data-filter={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{words.pl.filter[f]}<span>{n}</span></button>; })}
        <span className="mh-count">{filtered.length === base.length ? words.pl.sessions(base.length) : words.pl.sessionsOf(filtered.length, base.length)}</span>
      </div>}
      {failed ? <Empty title={w.unavailable} body=""><Btn onClick={() => { list.reload(); you.reload(); }}>{w.retry}</Btn></Empty>
        : !loaded ? <p className="mp-hint" role="status">{w.loading}</p>
        : !base.length ? <Empty title={empty.title} body={empty.body} icon={isYou ? <User size={22} /> : <History size={22} />}>
            {place.kind === "worktree" && <Btn data-go="folder-history" onClick={() => folderOfTree && shared.onPick({ kind: "folder", folder: folderOfTree })}>{words.pl.seeFolder(shared.folders.find(f => f.path === folderOfTree)?.name ?? "")}</Btn>}
            {place.kind === "folder" && <Btn data-go="workdesk-history" onClick={() => shared.onPick({ kind: "workdesk" })}>{words.pl.seeWorkdesk}</Btn>}
          </Empty>
        : !filtered.length ? <Empty title={w.noMatch} body={words.pl.noMatchHint}><Btn onClick={() => { setFilter("all"); setTree(null); }}>{words.pl.showAll}</Btn></Empty>
        : days.map(day => {
            const rows = filtered.filter(item => historyDay(item.startedAt) === day);
            const agents = new Set(rows.flatMap(r => r.participants.filter(p => p.kind === "agent").map(p => p.ref ?? p.name)));
            return <section className="mh-day" key={day} aria-label={dayName(day)}>
              <h3>{dayName(day)}<span>{words.pl.dayCount(rows.length, agents.size)}</span></h3>
              <div className="mh-rows">{rows.map(item => <HistoryCard key={`${item.workdesk}:${item.id}`} item={item} shared={shared} currentDesk={workdeskId} selected={selection?.id === item.id && selection.workdesk === item.workdesk} onOpen={el => { trigger.current = el; onSelect({ id: item.id, workdesk: item.workdesk, nonce: Date.now() }); }} />)}</div>
            </section>;
          })}
    </div>
    </main>
    <HistoryReader selection={selection} shared={shared} revision={list.revision} onClose={() => { onSelect(null); trigger.current?.focus(); }} onNote={onNote} onForgotten={() => { onSelect(null); list.reload(); if (isYou) you.reload(); heading.current?.focus(); }} />
  </>;
}

/** The selected session: who was involved, what Memory made of it, and its steps as Activity shows them. Escape closes it. */
function HistoryReader({ selection, shared, revision, onClose, onNote, onForgotten }: { selection: HistorySelection | null; shared: Shared; revision: number; onClose: () => void; onNote: (path: string, scope: MemoryScope, place?: { folder: string | null; worktree: string | null }) => void; onForgotten: () => void }) {
  const { w: words } = usePanel();
  const w = words.hv;
  const { detail, error, loading } = useHistoryDetail(selection?.workdesk ?? null, selection?.id ?? null, revision);
  const reader = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const forgetTrigger = useRef<HTMLButtonElement>(null);
  const open = !!selection;
  useEffect(() => { if (open && closeButton.current?.getClientRects().length) closeButton.current.focus(); }, [open, selection?.nonce]);
  useEffect(() => { reader.current?.scrollTo({ top: 0 }); setForgetting(false); setActionError(""); }, [selection?.id]);
  useEffect(() => {
    if (!selection?.ref || !detail) return;
    const cited = Array.from(reader.current?.querySelectorAll<HTMLElement>("[data-ref]") ?? []).find(el => el.dataset.ref === selection.ref);
    cited?.scrollIntoView({ block: "center" });
  }, [detail, selection?.ref]);
  useEffect(() => { if (forgetting) dialog.current?.showModal(); else dialog.current?.close(); }, [forgetting]);
  const forget = async () => {
    if (!selection || !detail || busy) return;
    setBusy(true); setActionError("");
    try {
      const result = await window.feynest.history.forget(selection.workdesk, detail.id);
      if (!result.ok) { setActionError(result.reason ?? w.actionFailed); return; }
      setForgetting(false); onForgotten();
    } catch { setActionError(w.actionFailed); } finally { setBusy(false); }
  };
  const ls = detail ? learnState(detail) : null;
  const range = detail ? `${historyTime(detail.startedAt)}${detail.endedAt ? `–${historyTime(detail.endedAt)}` : detail.status === "live" ? `–${words.pl.now}` : ""}` : "";
  const day = detail ? historyDay(detail.startedAt) : "";
  return (
    <aside ref={reader} className="mp-reader mh-reader" data-open={open || undefined} aria-label={w.taskTimeline} onKeyDown={e => { if (e.key === "Escape" && !forgetting && open) { e.stopPropagation(); onClose(); } }}>
      {open && <button type="button" ref={closeButton} className="mh-close" onClick={onClose} aria-label={w.close}><X size={14} />{words.pl.close}</button>}
      {!open ? <Empty title={w.readerEmpty} body={w.readerHint} icon={<History size={22} />} />
        : loading ? <p className="mp-hint" role="status">{w.loading}</p>
        : error ? <Empty title={w.unavailable} body="" />
        : !detail ? <Empty title={w.unavailable} body={words.pl.goneHint} /> : <>
        <div className="mp-crumb">{detail.task ? w.task(detail.task.n) : w.run} / {day === "today" ? w.today : day === "yesterday" ? w.yesterday : day}, {range}</div>
        <h2>{detail.title || w.untitled}</h2>
        <div className="mh-reader-tags"><StatusPill item={detail} /><WhereChip item={detail} at={{ kind: "workdesk" }} folders={shared.folders} fallback={shared.fallbackOf(detail)} onPick={shared.onPick} /></div>
        {detail.summary && <p className="mh-summary">{detail.summary}</p>}
        <div className="mh-tiles">
          <div><span>{words.pl.time}</span><b>{duration(detail.startedAt, detail.endedAt, detail.status === "live" ? Date.now() : undefined) || "–"}</b><small>{range}</small></div>
          <div><span>{words.pl.steps}</span><b>{detail.allSteps.length}</b><small>{words.pl.recorded}</small></div>
          <div data-state={ls ?? undefined}><span>{words.pl.learned}</span><b>{detail.learning.saved + detail.learning.waiting || "–"}</b><small>{ls === "saved" || ls === "waiting" ? words.pl.learnShort[ls] : words.pl.learn[ls ?? "unknown"]}</small></div>
        </div>
        <h3>{words.pl.involved}<span>{detail.participants.length}</span></h3>
        {detail.participants.length ? <div className="mh-people">{detail.participants.map((p, i) => <div key={`${p.ref ?? p.kind}:${i}`}><Avatar p={p} size={26} /><span><b>{participantName(p, words.learned.you, words.pl.feynest, words.learned.someone)}</b><small>{p.kind === "you" ? (p.asked ? words.pl.role.asked : words.pl.role.part) : p.kind === "feynest" ? words.pl.role.feynest : p.acted > 0 ? words.pl.role.steps(p.acted) : words.pl.role.part}</small></span></div>)}</div> : <p className="mp-hint">{words.pl.nobodyRecorded}</p>}
        <h3>{w.notes}</h3>
        {detail.notes.length > 0 ? <section className="mh-note-links" aria-label={w.notes}>{detail.notes.map(note => <button type="button" key={`${note.scope}:${note.name}`} data-scope={note.scope} onClick={() => onNote(note.filePath, note.scope, note.place)}><b>{note.title}</b><small>{words.layer[note.scope]}{note.state === "waiting" ? ` · ${w.waiting}` : ` · ${words.pl.saved}`}<ChevronRight size={12} /></small></button>)}</section>
          : <div className="mh-outcome" data-state={ls ?? undefined}><b>{words.pl.learn[ls ?? "unknown"]}</b><p>{words.pl.learnHint[ls ?? "unknown"]}</p></div>}
        {detail.gaps.length > 0 && <div className="mh-evidence-gaps"><h3>{w.incomplete}</h3><p>{w.missingHint}</p><ul>{detail.gaps.map((gap, i) => <li key={i}>{gap}</li>)}</ul></div>}
        <h3>{w.timeline}<span>{words.pl.stepsOldest(detail.allSteps.length)}</span></h3>
        {detail.allSteps.length ? <ol className="mh-acts mh-acts-full">{detail.allSteps.map(step => <StepLine key={step.id} step={step} item={detail} full cited={!!selection?.ref && selection.ref === step.id} />)}</ol> : <p className="mp-hint">{w.noTimeline}</p>}
        <details className="mh-raw"><summary>{w.details}</summary><pre>{JSON.stringify(detail.raw, null, 2)}</pre></details>
        <div className="mh-reader-actions">{detail.task && <Btn onClick={() => openTask(detail.task!.id)}>{words.pl.openTask(detail.task.n)}</Btn>}<Btn tone="danger" disabled={busy} onClick={e => { forgetTrigger.current = e.currentTarget; setForgetting(true); }}>{w.forget}</Btn></div>
      </>}
      <dialog ref={dialog} className="mh-forget" aria-label={w.forgetTitle} onCancel={() => setForgetting(false)} onClose={() => { setForgetting(false); forgetTrigger.current?.focus(); }}><h2>{w.forgetTitle}</h2><p>{w.forgetBody}</p><p>{w.forgetKept}</p>{actionError && <p role="alert">{actionError}</p>}<footer><Btn tone="quiet" disabled={busy} onClick={() => setForgetting(false)}>{words.cancel}</Btn><Btn tone="solid-danger" disabled={busy} onClick={() => void forget()}>{w.forget}</Btn></footer></dialog>
    </aside>
  );
}

/** The Notes tab's short look back: the latest three, and a way to all of them. */
export function RecentWork({ items, total, place, onOpen, onAll }: { items: HistoryItem[]; total: number; place: Place; onOpen: (item: HistoryItem) => void; onAll: () => void }) {
  const { w } = usePanel();
  return (
    <section className="mh-recent" aria-label={place.kind === "you" ? w.pl.recentYou : w.pl.recent}>
      <div className="mp-shelf-h"><h3>{place.kind === "you" ? w.pl.recentYou : w.pl.recent}</h3><span className="mp-n">{total > items.length ? w.pl.nOf(items.length, total) : total}</span>
        <span className="mp-shelf-right"><button type="button" className="mp-link mh-see-all" data-tab="history" onClick={onAll}>{w.pl.seeAll}<ChevronRight size={12} aria-hidden="true" /></button></span></div>
      {items.length ? <div className="mh-mini">{items.map(item => <button type="button" key={`${item.workdesk}:${item.id}`} data-id={item.id} onClick={() => onOpen(item)}>
        <time dateTime={item.startedAt}><Clock size={11} aria-hidden="true" />{historyDay(item.startedAt) === "today" ? historyTime(item.startedAt) : historyDay(item.startedAt) === "yesterday" ? w.hv.yesterday : historyDay(item.startedAt)}</time>
        <b>{item.title || w.hv.untitled}</b>
        <Avatars people={item.participants} max={3} />
        <StatusPill item={item} />
      </button>)}</div> : <p className="mp-hint">{place.kind === "you" ? w.pl.empty.you : w.pl.noRecent}</p>}
    </section>
  );
}
