import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, Folder, GitBranch, Layers, Lock, Monitor, User } from "lucide-react";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import type { MemoryNote } from "../../../shared/memory";
import { agentIcon } from "../../toolbar/agentIcons";
import { usePanel } from "./panelContext";
import { cliName } from "./parts";
import { placeKey, samePath, type FolderInfo, type Place } from "./placesModel";

/** What a row counts: live notes, what waits for the person, and the agents working there now. */
export interface PlaceStat {
  notes: number;
  waiting: number;
  working: Array<{ id: string; name: string; type: string }>;
}

function Working({ agents }: { agents: PlaceStat["working"] }) {
  const { w } = usePanel();
  if (!agents.length) return null;
  return (
    <span className="mp-nwho" title={w.pl.workingNow(agents.map((a) => a.name))}>
      {agents.slice(0, 3).map((a) => (findAgentAdapter(a.type) ? <img key={a.id} src={agentIcon(a.type)} alt="" draggable={false} /> : <span key={a.id} className="mh-av-shell">$</span>))}
      <span className="mp-sr">{w.pl.workingNow(agents.map((a) => `${a.name} (${cliName(a.type)})`))}</span>
    </span>
  );
}

function Row({ place, on, inc, icon, name, sub, stat, caret, indent, onPick, refEl }: { place: Place; on: boolean; inc: boolean | null; icon: ReactNode; name: string; sub?: string; stat: PlaceStat; caret?: ReactNode; indent?: boolean; onPick: () => void; refEl: (el: HTMLButtonElement | null) => void }) {
  const { w } = usePanel();
  return (
    <div className="mp-nrow" data-kind={place.kind} data-on={on || undefined} data-indent={indent || undefined}>
      <span className="mp-ninc" data-inc={inc || undefined} aria-hidden="true">{inc && <Check size={10} strokeWidth={3} />}</span>
      {caret ?? <span className="mp-ncaret-gap" />}
      <button type="button" ref={refEl} className="mp-npick" data-place={placeKey(place)} aria-current={on ? "page" : undefined} onClick={onPick}>
        <span className="mp-nti" data-scope={place.kind} aria-hidden="true">{icon}</span>
        <span className="mp-nname">
          <b>{name}</b>
          {sub && <small>{sub}</small>}
        </span>
        <Working agents={stat.working} />
        <span className="mp-ncnt" aria-label={w.pl.notesCount(stat.notes)}>{stat.notes || "–"}</span>
        <span className="mp-nwait" aria-label={stat.waiting ? w.pl.waitingCount(stat.waiting) : undefined}>{stat.waiting > 0 && (place.kind === "worktree" ? <i className="mp-wdot" /> : <i className="mp-wpill">{stat.waiting}</i>)}</span>
        {inc !== null && <span className="mp-sr">{inc ? w.pl.given : w.pl.notGiven}</span>}
      </button>
    </div>
  );
}

/**
 * The left list: places only. You and the workdesk, then every folder on the
 * workdesk, each opening inline to its linked worktrees. The highlighted row
 * is always the place on the right. Checks mark the layers an agent in the
 * picked place starts with.
 */
export function PlacesNav({ place, onPick, folders, stats, total, native }: {
  place: Place;
  onPick: (p: Place) => void;
  folders: readonly FolderInfo[];
  stats: (p: Place) => PlaceStat;
  /** The notes an agent in the picked folder or worktree starts with. */
  total: number;
  /** The picked folder's CLI memory, read-only. */
  native: { cli: string; notes: MemoryNote[] } | null;
}) {
  const { w, placeName, select, selected } = usePanel();
  const [nativeOpen, setNativeOpen] = useState(false);
  // Narrow panes show the list as a sheet under a bar naming the place.
  const [sheet, setSheet] = useState(false);
  const pickAndClose = (p: Place) => { setSheet(false); onPick(p); };
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  let i = 0;
  const ref = () => { const n = i++; return (el: HTMLButtonElement | null) => { refs.current[n] = el; }; };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = refs.current.filter((b): b is HTMLButtonElement => !!b && b.isConnected);
    const at = all.findIndex((b) => b === document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };
  const pickedFolder = place.kind === "folder" || place.kind === "worktree" ? place.folder : null;
  const isOpen = (f: FolderInfo) => !closed.has(f.path) || samePath(f.path, pickedFolder);
  const toggle = (f: FolderInfo) => setClosed((s) => { const n = new Set(s); if (isOpen(f)) n.add(f.path); else n.delete(f.path); return n; });
  const wtCount = folders.reduce((n, f) => n + f.worktrees.length, 0);
  const pickedName = place.kind === "folder" ? folders.find((f) => f.path === place.folder)?.name : place.kind === "worktree" ? folders.flatMap((f) => f.worktrees).find((t) => t.path === place.worktree)?.name : null;
  const hereName = place.kind === "you" ? w.layer.you : place.kind === "workdesk" ? placeName.workdesk : pickedName ?? "";
  const hereStat = stats(place);
  return (
    <aside className="mp-nav" aria-label={w.pl.placesLabel} data-sheet={sheet || undefined}>
      <button type="button" className="mp-navbar" aria-expanded={sheet} onClick={() => setSheet((v) => !v)}>
        <span className="mp-nti" data-scope={place.kind} aria-hidden="true">{place.kind === "you" ? <User size={14} /> : place.kind === "workdesk" ? <Monitor size={14} /> : place.kind === "folder" ? <Folder size={14} /> : <GitBranch size={13} />}</span>
        <span className="mp-nname"><b>{hereName}</b><small>{w.pl.placesLabel}</small></span>
        <span className="mp-ncnt">{hereStat.notes || "–"}</span>
        <ChevronDown size={14} className="mp-navbar-chev" aria-hidden="true" />
      </button>
      <div className="mp-cap">
        <span className="mp-cap-h"><Layers size={12} aria-hidden="true" />{w.pl.capTitle}</span>
        <p>{pickedName ? w.pl.capPicked(pickedName, place.kind === "worktree" ? 4 : 3, total) : w.pl.capNone}</p>
      </div>
      <div className="mp-nlist" onKeyDown={onKey}>
        <Row place={{ kind: "you" }} on={place.kind === "you"} inc icon={<User size={14} />} name={w.layer.you} sub={w.everyWorkdesk} stat={stats({ kind: "you" })} onPick={() => pickAndClose({ kind: "you" })} refEl={ref()} />
        <Row place={{ kind: "workdesk" }} on={place.kind === "workdesk"} inc icon={<Monitor size={14} />} name={w.layer.workdesk} sub={placeName.workdesk} stat={stats({ kind: "workdesk" })} onPick={() => pickAndClose({ kind: "workdesk" })} refEl={ref()} />
        <div className="mp-nsec"><span>{w.pl.folders}</span><small>{w.pl.folderCount(folders.length, wtCount)}</small></div>
        {folders.length === 0 && <p className="mp-hint mp-nnone">{w.noFolder.body}</p>}
        {folders.map((f) => {
          const open = isOpen(f);
          const fp: Place = { kind: "folder", folder: f.path };
          const own = stats(fp);
          const rolled = open ? own : { ...own, waiting: own.waiting + f.worktrees.reduce((n, t) => n + stats({ kind: "worktree", folder: f.path, worktree: t.path }).waiting, 0) };
          const inFolder = samePath(pickedFolder, f.path);
          return (
            <div key={f.path} className="mp-nfolder">
              <Row
                place={fp}
                on={place.kind === "folder" && samePath(place.folder, f.path)}
                inc={inFolder}
                icon={<Folder size={14} />}
                name={f.name}
                sub={open || !f.worktrees.length ? tilde(f.path) : w.pl.folderSub(f.worktrees.length, tilde(f.path))}
                stat={rolled}
                caret={f.worktrees.length ? (
                  <button type="button" className="mp-ncaret" aria-expanded={open} aria-label={open ? w.pl.collapse(f.name) : w.pl.expand(f.name)} onClick={() => toggle(f)}>
                    {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  </button>
                ) : undefined}
                onPick={() => { pickAndClose(fp); setClosed((s) => { const n = new Set(s); n.delete(f.path); return n; }); }}
                refEl={ref()}
              />
              {open && f.worktrees.map((t) => {
                const tp: Place = { kind: "worktree", folder: f.path, worktree: t.path };
                const on = place.kind === "worktree" && samePath(place.worktree, t.path);
                return <Row key={t.path} place={tp} on={on} inc={on} indent icon={<GitBranch size={13} />} name={t.name} stat={stats(tp)} onPick={() => pickAndClose(tp)} refEl={ref()} />;
              })}
            </div>
          );
        })}
      </div>
      {native && (
        <div className="mp-native">
          <Lock size={14} strokeWidth={1.7} aria-hidden="true" />
          <div>
            <b>{w.nativeTitle(cliName(native.cli), placeName.folder)}</b>
            {w.nativeBody(native.notes.length, cliName(native.cli))}
            <button type="button" className="mp-link mp-native-toggle" aria-expanded={nativeOpen} onClick={() => setNativeOpen((v) => !v)}>{nativeOpen ? w.nativeHide : w.nativeOpen}</button>
            {nativeOpen && (
              <ul className="mp-native-list">
                {native.notes.map((n) => (
                  <li key={n.filePath}>
                    <button type="button" data-sel={selected === n.filePath || undefined} onClick={() => select(n.filePath ?? null)}>{n.description}</button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      <div className="mp-nlegend" aria-hidden="true">
        <span><span className="mp-ninc" data-inc><Check size={9} strokeWidth={3} /></span>{w.pl.legendGiven}</span>
        <span><i className="mp-wdot" />{w.pl.legendWaiting}</span>
        <span><span className="mp-nwho mp-nwho-legend"><User size={10} /></span>{w.pl.legendWorking}</span>
      </div>
    </aside>
  );
}

const tilde = (p: string) => {
  const home = /^\/Users\/[^/]+|^\/home\/[^/]+/.exec(p)?.[0];
  return home ? `~${p.slice(home.length)}` : p;
};
