import type { ReactNode } from "react";
import { Folder, GitBranch, Monitor, Search, User } from "lucide-react";
import type { HistoryItem } from "../../../shared/history";
import type { MemoryNote } from "../../../shared/memory";
import { historyDay, historyTime } from "./historyModel";
import { Avatars } from "./HistoryParts";
import { isLive, noteMatches } from "./memoryModel";
import { usePanel } from "./panelContext";
import { Empty } from "./parts";
import { itemMatches, locate, placeKey, samePath, type FolderInfo, type Place } from "./placesModel";

/** The query's words marked in a line of text. */
function Marked({ text, query }: { text: string; query: string }) {
  const words = query.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${words.join("|")})`, "gi"));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

export interface SearchSource {
  you: MemoryNote[];
  workdesk: MemoryNote[];
  folder: (f: FolderInfo) => MemoryNote[];
  worktree: (f: FolderInfo, t: FolderInfo["worktrees"][number]) => MemoryNote[];
  history: HistoryItem[];
  fallbackOf: (item: HistoryItem) => { folder: string; worktree: string | null } | null;
}

const shown = (n: MemoryNote) => isLive(n) || n.status === "pending";

/**
 * Search covers every place by default, grouped by place with the picked
 * one first. A chip in the field narrows it to one place; it goes with ×,
 * or Backspace in an empty field.
 */
export function SearchEverywhere({ query, only, current, folders, source, onOnly, onOpenNote, onOpenItem, onPick }: {
  query: string;
  only: Place | null;
  current: Place;
  folders: readonly FolderInfo[];
  source: SearchSource;
  onOnly: (p: Place) => void;
  onOpenNote: (note: MemoryNote, at: Place) => void;
  onOpenItem: (item: HistoryItem, at: Place) => void;
  onPick: (p: Place) => void;
}) {
  const { w } = usePanel();
  const q = query.trim();
  const noteHits = (notes: MemoryNote[]) => notes.filter((n) => shown(n) && noteMatches(n, q));
  const history = source.history.filter((i) => itemMatches(i, q));
  const where = (i: HistoryItem) => locate(i, folders, source.fallbackOf(i));
  const inScope = (p: Place) => {
    if (!only) return true;
    if (only.kind === "folder") return p.kind !== "you" && p.kind !== "workdesk" && samePath((p as { folder: string }).folder, only.folder);
    return placeKey(only) === placeKey(p);
  };

  const pickedFolder = current.kind === "folder" || current.kind === "worktree" ? current.folder : null;
  const ordered = [...folders].sort((a, b) => Number(samePath(b.path, pickedFolder)) - Number(samePath(a.path, pickedFolder)));
  const groups: ReactNode[] = [];
  let total = 0;

  const noteRow = (n: MemoryNote, at: Place) => (
    <button type="button" key={n.filePath ?? n.name} className="mh-hit" data-hit="note" data-scope={n.scope} onClick={() => onOpenNote(n, at)}>
      <i className="mp-dot" data-scope={n.scope} aria-hidden="true" />
      <span><Marked text={n.description} query={q} /></span>
      {n.status === "pending" && <small className="mp-need">{w.pl.waitingForYou}</small>}
    </button>
  );
  const itemRow = (i: HistoryItem, at: Place) => (
    <button type="button" key={`${i.workdesk}:${i.id}`} className="mh-hit" data-hit="history" onClick={() => onOpenItem(i, at)}>
      <Avatars people={i.participants} max={3} />
      <span><Marked text={i.title || w.hv.untitled} query={q} /></span>
      <small>{[i.task ? w.hv.task(i.task.n) : null, historyDay(i.startedAt) === "today" ? historyTime(i.startedAt) : historyDay(i.startedAt) === "yesterday" ? w.hv.yesterday : historyDay(i.startedAt)].filter(Boolean).join(" · ")}</small>
    </button>
  );

  // You and the workdesk: their notes; the workdesk also has work with no recorded place.
  for (const [p, icon, name, notes] of [
    [{ kind: "you" } as Place, <User size={13} />, w.layer.you, source.you],
    [{ kind: "workdesk" } as Place, <Monitor size={13} />, w.layer.workdesk, source.workdesk],
  ] as const) {
    if (!inScope(p)) continue;
    const hits = noteHits([...notes]);
    const work = p.kind === "workdesk" ? history.filter((i) => !where(i)) : [];
    if (!hits.length && !work.length) continue;
    total += hits.length + work.length;
    groups.push(
      <section key={p.kind} className="mh-sgroup" data-place={placeKey(p)}>
        <header><span className="mp-nti" data-scope={p.kind}>{icon}</span><b>{name}</b><span className="mp-spacer" />{!only && <button type="button" className="mp-link" onClick={() => onOnly(p)}><Search size={11} />{w.pl.onlyHere}</button>}<button type="button" className="mp-link" onClick={() => onPick(p)}>{w.pl.open}</button></header>
        {hits.map((n) => noteRow(n, p))}
        {work.map((i) => itemRow(i, p))}
      </section>,
    );
  }

  for (const f of ordered) {
    const fp: Place = { kind: "folder", folder: f.path };
    const whole = only && only.kind === "worktree" ? [] : noteHits(source.folder(f));
    const wholeWork = only && only.kind === "worktree" ? [] : history.filter((i) => { const at = where(i); return at && samePath(at.folder.path, f.path) && !at.worktree; });
    const trees = f.worktrees.map((t) => {
      const tp: Place = { kind: "worktree", folder: f.path, worktree: t.path };
      if (!inScope(tp)) return null;
      const notes = noteHits(source.worktree(f, t));
      const work = history.filter((i) => where(i)?.worktree && samePath(where(i)!.worktree!.path, t.path));
      const named = q && t.name.toLocaleLowerCase().includes(q.toLocaleLowerCase());
      if (!notes.length && !work.length && !named) return null;
      return { t, tp, notes, work, named };
    }).filter((x): x is NonNullable<typeof x> => !!x);
    if (!inScope(fp) && !trees.length) continue;
    if (!whole.length && !wholeWork.length && !trees.length) continue;
    total += whole.length + wholeWork.length + trees.reduce((n, x) => n + x.notes.length + x.work.length + (x.named && !x.notes.length && !x.work.length ? 1 : 0), 0);
    groups.push(
      <section key={f.path} className="mh-sgroup" data-place={placeKey(fp)}>
        <header><span className="mp-nti" data-scope="folder"><Folder size={13} /></span><b>{f.name}</b><small>{f.path}</small>{samePath(f.path, pickedFolder) && <em>{w.pl.picked}</em>}<span className="mp-spacer" />{!only && <button type="button" className="mp-link" data-only={placeKey(fp)} onClick={() => onOnly(fp)}><Search size={11} />{w.pl.onlyHere}</button>}<button type="button" className="mp-link" onClick={() => onPick(fp)}>{w.pl.open}</button></header>
        {(whole.length > 0 || wholeWork.length > 0) && <div className="mh-ssub"><span><Folder size={11} />{w.pl.wholeFolder}</span></div>}
        {whole.map((n) => noteRow(n, fp))}
        {wholeWork.map((i) => itemRow(i, fp))}
        {trees.map(({ t, tp, notes, work, named }) => (
          <div key={t.path}>
            <div className="mh-ssub"><span><GitBranch size={11} />{t.name}</span>{(!only || only.kind !== "worktree") && <button type="button" className="mp-link" data-only={placeKey(tp)} onClick={() => onOnly(tp)}><Search size={11} />{w.pl.onlyThere}</button>}</div>
            {notes.map((n) => noteRow(n, tp))}
            {work.map((i) => itemRow(i, tp))}
            {named && !notes.length && !work.length && <button type="button" className="mh-hit" data-hit="place" onClick={() => onPick(tp)}><GitBranch size={12} /><span>{w.pl.worktreeNamed}<Marked text={t.name} query={q} /></span><small>{w.pl.notesCount(source.worktree(f, t).filter(isLive).length)}</small></button>}
          </div>
        ))}
      </section>,
    );
  }

  const wtCount = folders.reduce((n, f) => n + f.worktrees.length, 0);
  const currentName = current.kind === "you" ? w.layer.you : current.kind === "workdesk" ? w.layer.workdesk : current.kind === "folder" ? folders.find((f) => samePath(f.path, current.folder))?.name : folders.flatMap((f) => f.worktrees).find((t) => samePath(t.path, current.worktree))?.name;
  return (
    <>
      <div className="mp-phead">
        <div className="mp-crumb">{w.pl.search} / {only ? w.pl.onlyIn(placeName(only, folders, w)) : w.pl.everywhere(folders.length, wtCount)}</div>
        <h2>“{q}”</h2>
        <p className="mh-search-sum">{w.pl.matches(total)}{!only && current.kind !== "workdesk" && currentName && <button type="button" className="mp-link" data-only-current onClick={() => onOnly(current)}><Search size={12} />{w.pl.onlySearchIn(currentName)}</button>}</p>
      </div>
      {groups.length ? <div className="mh-sgroups">{groups}</div> : <Empty icon={<Search size={22} strokeWidth={1.5} />} title={w.matchTitle(0, q)} body={only ? w.pl.noMatchOnly : w.noMatch} />}
    </>
  );
}

export function placeName(p: Place, folders: readonly FolderInfo[], w: ReturnType<typeof usePanel>["w"]): string {
  if (p.kind === "you") return w.layer.you;
  if (p.kind === "workdesk") return w.layer.workdesk;
  const f = folders.find((x) => samePath(x.path, p.folder));
  if (p.kind === "folder") return f?.name ?? p.folder;
  const t = f?.worktrees.find((x) => samePath(x.path, p.worktree));
  return `${f?.name ?? ""} › ${t?.name ?? p.worktree}`;
}

