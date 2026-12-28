import { Dropdown } from "./ui/parts";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Eye, Folder, GitBranch, Monitor, Search, User, X } from "lucide-react";
import type { CuratorReviews, CuratorSetupStatus } from "../../shared/curator";
import type { HistoryItem } from "../../shared/history";
import type { LaunchBrief, MemoryAction, MemoryNote, MemoryScope, MemoryViewData } from "../../shared/memory";
import { useT } from "../i18n/useT";
import { terminalName } from "../actions/terminalLookup";
import { findAgentAdapter } from "../../shared/agent-adapters";
import { agentIcon } from "../toolbar/agentIcons";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { openTask } from "../tasks/taskActions";
import { taskById } from "../tasks/taskStore";
import { useAgents } from "../tasks/useAgents";
import { CuratorControl } from "./memory/CuratorControl";
import { CuratorTidyBar } from "./memory/CuratorTidyBar";
import { LayerPage, type PickedAgent } from "./memory/LayerPage";
import { PlaceHistory, RecentWork, useHistoryList, useYouHistory, type HistorySelection, type Shared } from "./memory/HistoryView";
import { useMemoryFocus } from "./memory/memoryFocus";
import { branchName, briefMarks, givenCounts, heldCount, isLive, LAYERS, markOf, noteKey, notesOfLayer, proposalsFor, type PanelPlace } from "./memory/memoryModel";
import { findNote, NoteReader } from "./memory/NoteReader";
import { PanelCtx, type ActResult, type PanelContext } from "./memory/panelContext";
import { cliName, runnerName } from "./memory/parts";
import { PlacesNav, type PlaceStat } from "./memory/PlacesNav";
import { placeName as nameOfPlace, SearchEverywhere, type SearchSource } from "./memory/SearchEverywhere";
import { inPlace, placeKey, samePath, scopeOf, type FolderInfo, type Place, type PlaceView } from "./memory/placesModel";
import "./memory/memory.css";
import "./memory/places.css";

/**
 * Feynest's memory, by place (T-66). The left list holds places only: You,
 * this workdesk, and its folders, each opening to its linked worktrees.
 * The place picked there is the one on the right, as Notes (what an agent
 * there starts with, and what waits to join) or History (the recorded work
 * there). Search looks through every place and groups what it finds by
 * place; a chip in the field narrows it to one.
 */
export type MemoryViewTarget = { mode: "workdesk"; workdeskId: string } | { mode: "folder"; folder: string; worktrees: string[] };

const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

interface FolderSpec { folder: string | null; worktrees: string[] }

/** Memory for every folder on the workdesk: one view each, so every row can show its counts. */
function useAllMemory(workdeskId: string | null, specs: FolderSpec[]): { views: Array<MemoryViewData | null> | null; reload: () => void } {
  const [views, setViews] = useState<Array<MemoryViewData | null> | null>(null);
  const key = `${workdeskId}|${JSON.stringify(specs)}`;
  const generation = useRef(0);
  const reload = useCallback(() => {
    const api = window.feynest?.memory;
    if (!api?.view) return;
    const current = ++generation.current;
    void Promise.all(
      specs.map((spec) => api.view({ workdeskId: workdeskId ?? undefined, folder: spec.folder ?? undefined, worktrees: spec.worktrees }).catch(() => null)),
    ).then((next) => { if (current === generation.current) setViews(next); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    setViews(null);
    reload();
    const off = window.feynest?.memory?.onStoreChanged?.(reload);
    return () => { ++generation.current; off?.(); };
  }, [reload]);
  return { views, reload };
}

function useCurator(workdeskId: string | null): { status: CuratorSetupStatus | null; reviews: CuratorReviews | null; reload: () => void; setStatus: (s: CuratorSetupStatus | null) => void } {
  const [status, setStatus] = useState<CuratorSetupStatus | null>(null);
  const [reviews, setReviews] = useState<CuratorReviews | null>(null);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const api = window.feynest?.curator;
    if (!api) return;
    void api
      .status?.()
      .then(setStatus)
      .catch(() => {});
    const current = ++generation.current;
    if (workdeskId)
      void api
        .reviews?.(workdeskId)
        .then((next) => { if (current === generation.current) setReviews(next); })
        .catch(() => {});
  }, [workdeskId]);
  useEffect(() => {
    setReviews(null);
    reload();
    const offA = window.feynest?.curator?.onChanged?.(reload);
    const offB = window.feynest?.memory?.onStoreChanged?.(reload);
    return () => {
      ++generation.current;
      offA?.();
      offB?.();
    };
  }, [reload]);
  return { status, reviews, reload, setStatus };
}

/** Every agent's launch brief on this workdesk, kept fresh as agents start. */
function useBriefs(ids: string[]): Record<string, LaunchBrief | null> {
  const [briefs, setBriefs] = useState<Record<string, LaunchBrief | null>>({});
  const key = ids.join("|");
  useEffect(() => {
    const api = window.feynest?.memory;
    if (!api?.launchBrief) return;
    let alive = true;
    const load = (id: string) =>
      void api
        .launchBrief(id)
        .then((b) => alive && setBriefs((prev) => ({ ...prev, [id]: b })))
        .catch(() => {});
    for (const id of ids) load(id);
    const off = api.onLaunchBrief?.((id) => {
      if (ids.includes(id)) load(id);
    });
    return () => {
      alive = false;
      off?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return briefs;
}

function useWhen(w: ReturnType<typeof useT>["mp"]) {
  return useCallback(
    (iso: string | null | undefined) => {
      if (!iso) return "";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "";
      const ms = Date.now() - d.getTime();
      const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
      if (ms < 60_000 && ms > -60_000) return w.justNow;
      if (ms < 3_600_000 && ms > 0) return w.minutesAgo(Math.round(ms / 60_000));
      if (d.toDateString() === new Date().toDateString()) return w.today(time);
      return `${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
    },
    [w],
  );
}

interface Toast {
  id: number;
  message: string;
  undo?: () => Promise<unknown>;
}

const NO_STAT: PlaceStat = { notes: 0, waiting: 0, working: [] };

/** The place an agent works in: its worktree when that is a linked one, else its folder. */
function placeOfPath(projects: ReturnType<typeof useProjectStore.getState>["projects"], path: string): Place | null {
  for (const p of projects) {
    const tree = p.worktrees.find((x) => same(x.path, path));
    if (tree) return tree.isPrimary || same(tree.path, p.path) ? { kind: "folder", folder: p.path } : { kind: "worktree", folder: p.path, worktree: tree.path };
    if (same(p.path, path)) return { kind: "folder", folder: p.path };
  }
  return null;
}

export function MemoryView({ target, initialHistory = false }: { target: MemoryViewTarget; initialHistory?: boolean }) {
  const t = useT();
  const w = t.mp;
  const when = useWhen(w);
  const projects = useProjectStore((s) => s.projects);
  const activeCanvasId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const canvases = useCanvasRegistryStore((s) => s.canvases);
  const workdeskId = target.mode === "workdesk" ? target.workdeskId : activeCanvasId;
  const workdeskName = canvases.find((c) => c.id === workdeskId)?.name ?? w.layer.workdesk;
  const agents = useAgents();
  const focus = useMemoryFocus();

  // Every folder on the workdesk and its linked worktrees. A folder's main checkout has no layer of its own.
  const linkedOf = useCallback((p: (typeof projects)[number]) => p.worktrees.filter((x) => !x.isPrimary && !same(x.path, p.path)), []);
  const specs = useMemo<FolderSpec[]>(
    () => (projects.length ? projects.map((p) => ({ folder: p.path, worktrees: linkedOf(p).map((x) => x.path) })) : [{ folder: null, worktrees: [] }]),
    [projects, linkedOf],
  );
  const { views, reload } = useAllMemory(workdeskId, specs);
  const cur = useCurator(workdeskId);
  const folders = useMemo<FolderInfo[]>(
    () =>
      projects.map((p, i) => {
        const d = projects.length ? (views?.[i] ?? null) : null;
        return {
          path: p.path,
          resolved: d?.folderPath ?? null,
          name: p.name,
          worktrees: linkedOf(p).map((x) => ({ path: x.path, resolved: d?.worktrees.find((tr) => same(tr.path, x.path) || branchName(tr.path) === branchName(x.path))?.path ?? null, name: x.name || branchName(x.path) })),
        };
      }),
    [projects, views, linkedOf],
  );
  const viewOf = (folder: string | null): MemoryViewData | null => {
    if (!views) return null;
    const i = folder ? projects.findIndex((p) => same(p.path, folder)) : -1;
    return i >= 0 ? (views[i] ?? null) : (views.find(Boolean) ?? null);
  };

  // The place on the right, and which of its two views.
  const [place, setPlace] = useState<Place>(() => {
    if (focus.layer === "you" || focus.layer === "workdesk") return { kind: focus.layer };
    const opened = target.mode === "folder" ? target.folder : null;
    return (opened && placeOfPath(projects, opened)) || { kind: "workdesk" };
  });
  const [view, setView] = useState<PlaceView>(() => (initialHistory || focus.history ? "history" : "notes"));
  const [sel, setSel] = useState<HistorySelection | null>(null);
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<Place | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [curOpen, setCurOpen] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastId = useRef(0);
  const findRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const folderOf = (p: Place) => (p.kind === "folder" || p.kind === "worktree" ? (folders.find((f) => samePath(f.path, p.folder)) ?? null) : null);
  const treeOf = (p: Place) => (p.kind === "worktree" ? (folderOf(p)?.worktrees.find((x) => samePath(x.path, p.worktree)) ?? null) : null);
  // A place that has gone (its folder was removed) falls back to the workdesk.
  const known = place.kind === "you" || place.kind === "workdesk" || (place.kind === "folder" ? !!folderOf(place) : !!treeOf(place));
  const here: Place = known || !views ? place : { kind: "workdesk" };
  const data = viewOf(here.kind === "folder" || here.kind === "worktree" ? here.folder : null);
  const anyData = viewOf(null);

  const pick = useCallback((p: Place) => {
    setPlace(p);
    setSelected(null);
    setSel(null);
    setQuery("");
    setOnly(null);
  }, []);
  const showView = (v: PlaceView) => {
    setView(v);
    setSelected(null);
    if (v === "notes" && focus.history) focus.setLayer(null);
  };

  // "What this agent started with" and "Open in Memory" pick a layer.
  useEffect(() => {
    const layer = focus.layer;
    if (!layer) return;
    setView("notes");
    setPlace((p) => {
      if (layer === "you" || layer === "workdesk") return { kind: layer };
      if (layer === "folder") return p.kind === "worktree" ? { kind: "folder", folder: p.folder } : p.kind === "folder" ? p : folders[0] ? { kind: "folder", folder: folders[0].path } : p;
      if (p.kind === "worktree") return p;
      const f = (p.kind === "folder" ? folders.find((x) => samePath(x.path, p.folder)) : null) ?? folders.find((x) => x.worktrees.length);
      return f?.worktrees[0] ? { kind: "worktree", folder: f.path, worktree: f.worktrees[0].path } : p;
    });
    focus.setLayer(null);
  }, [focus.layer, focus, folders]);

  // A task's or a run's "History" opens the workdesk's History on it.
  useEffect(() => {
    if (!focus.history) return;
    setView("history");
    setQuery("");
    setSelected(null);
    if (focus.historyId && workdeskId) {
      setPlace({ kind: "workdesk" });
      setSel({ id: focus.historyId, workdesk: workdeskId, ref: focus.historyRef, nonce: focus.historyNonce });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus.historyNonce, focus.history]);

  // Agents and what each started with.
  const agentIds = useMemo(() => agents.map((a) => a.id), [agents]);
  const briefs = useBriefs(agentIds);
  const counts = useMemo(() => givenCounts(agentIds.map((id) => briefs[id] ?? null)), [agentIds, briefs]);
  const pickedChoice = focus.agentId ? (agents.find((a) => a.id === focus.agentId) ?? null) : null;
  const picked: PickedAgent | null = pickedChoice ? { id: pickedChoice.id, name: pickedChoice.name, cli: cliName(pickedChoice.type), brief: briefs[pickedChoice.id] ?? null } : null;
  const marks = useMemo(() => (picked ? briefMarks(picked.brief) : null), [picked?.brief, picked]);

  const pickAgent = (id: string | null) => {
    focus.setAgent(id);
    const a = id ? agents.find((x) => x.id === id) : null;
    const at = a ? placeOfPath(projects, a.worktree) : null;
    if (at) { setPlace(at); setView("notes"); setSelected(null); }
  };

  const showToast = useCallback((message: string, undo?: () => Promise<unknown>) => {
    toastId.current += 1;
    setToast({ id: toastId.current, message, undo });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast((c) => (c?.id === toast.id ? null : c)), toast.undo ? 8000 : 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const panelPlace: PanelPlace = useMemo(
    () => ({ workdeskId, folder: data?.folderPath ?? null, worktree: here.kind === "worktree" ? (treeOf(here)?.resolved ?? null) : null }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workdeskId, data, placeKey(here), folders],
  );

  const allNotes = useMemo(() => {
    const out: MemoryNote[] = LAYERS.flatMap((s) => notesOfLayer(data, s, panelPlace.worktree));
    for (const n of data?.native ?? []) out.push(...n.notes);
    return out;
  }, [data, panelPlace.worktree]);

  const act = useCallback(
    async (action: MemoryAction, done?: string, undo?: () => Promise<unknown>): Promise<ActResult> => {
      const api = window.feynest?.memory;
      if (!api?.act) return { ok: false, reason: "unavailable" };
      const r = await api.act(action);
      if (!r.ok) {
        showToast(r.reason === "conflict" ? w.toast.conflict : w.failed(r.reason ?? "unknown"));
        reload();
      } else if (done) showToast(done, undo);
      return r;
    },
    [reload, showToast, w],
  );

  const names = useMemo(() => new Map(agents.map((a) => [a.id, a.name])), [agents]);
  const nameOf = useCallback(
    (by: string) => {
      if (!by || by === "you") return w.learned.you;
      const [head, rest] = by.includes(":") ? [by.slice(0, by.indexOf(":")), by.slice(by.indexOf(":") + 1)] : [by, ""];
      if (head === "agent" && rest) return names.get(rest) ?? terminalName(rest) ?? w.learned.someone;
      if (head === "curator") return w.learned.curator(runnerName(rest || "agent"));
      if (names.has(by)) return names.get(by)!;
      const term = terminalName(by);
      if (term) return term;
      if (["claude", "codex", "opencode", "antigravity"].includes(head)) return cliName(head);
      return w.learned.someone;
    },
    [names, w],
  );

  const titleOf = useCallback(
    (scope: MemoryScope, name: string) => notesOfLayer(data, scope, panelPlace.worktree).find((n) => n.name === name)?.description ?? name.replace(/-/g, " "),
    [data, panelPlace.worktree],
  );

  const hereFolder = folderOf(here);
  const hereTree = treeOf(here);
  const placeName: Record<MemoryScope, string> = {
    you: w.everyWorkdesk,
    workdesk: workdeskName,
    folder: hereFolder?.name ?? (folders[0]?.name ?? w.noFolderPlace),
    worktree: hereTree?.name ?? w.noBranchPlace,
  };

  // Recorded work: the workdesk's for every place but You, which has its own across workdesks.
  const list = useHistoryList(workdeskId);
  const you = useYouHistory(here.kind === "you");
  const termPlace = useMemo(() => {
    const m = new Map<string, { folder: string; worktree: string | null }>();
    for (const p of projects)
      for (const tree of p.worktrees)
        for (const term of tree.terminals) m.set(`terminal:${term.id}`, { folder: p.path, worktree: tree.isPrimary || same(tree.path, p.path) ? null : tree.path });
    return m;
  }, [projects]);
  const fallbackOf = useCallback(
    (item: HistoryItem) => {
      for (const p of item.participants) if (p.ref && termPlace.has(p.ref)) return termPlace.get(p.ref)!;
      return null;
    },
    [termPlace],
  );
  const workdeskNames = useMemo(() => Object.fromEntries(canvases.map((c) => [c.id, c.name])), [canvases]);
  const labelOf = useCallback((p: Place) => (p.kind === "workdesk" ? workdeskName : nameOfPlace(p, folders, w).split(" › ").pop() ?? ""), [folders, w, workdeskName]);
  const shared: Shared = useMemo(
    () => ({ place: here, placeLabel: labelOf(here), folders, fallbackOf, onPick: pick, workdeskNames }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [placeKey(here), labelOf, folders, fallbackOf, pick, workdeskNames],
  );
  const itemsIn = useCallback(
    (p: Place): HistoryItem[] | null => (p.kind === "you" ? (you.you?.items ?? null) : list.snapshot ? list.snapshot.items.filter((i) => inPlace(i, p, folders, fallbackOf(i))) : null),
    [you.you, list.snapshot, folders, fallbackOf],
  );

  // What each row counts.
  const stats = useCallback(
    (p: Place): PlaceStat => {
      const d = viewOf(p.kind === "folder" || p.kind === "worktree" ? p.folder : null);
      if (!d) return NO_STAT;
      const scope = scopeOf(p);
      const f = folderOf(p);
      const tree = treeOf(p);
      const pp: PanelPlace = { workdeskId, folder: d.folderPath, worktree: tree?.resolved ?? null };
      const notes = p.kind === "worktree" ? (tree?.resolved ? notesOfLayer(d, "worktree", tree.resolved) : []) : notesOfLayer(d, scope, null);
      const held = cur.reviews ? proposalsFor(cur.reviews.items, scope, pp).filter((i) => i.state === "held").length : 0;
      const working = agents
        .filter((a) => a.busy && (p.kind === "workdesk" || (p.kind === "worktree" ? same(a.worktree, p.worktree) : p.kind === "folder" && !!f && placeOfPath(projects, a.worktree)?.kind === "folder" && same(a.worktree, f.path) || (p.kind === "folder" && !!f && projects.find((x) => same(x.path, f.path))?.worktrees.some((x) => (x.isPrimary || same(x.path, f.path)) && same(x.path, a.worktree))))))
        .map((a) => ({ id: a.id, name: a.name, type: a.type }));
      return { notes: notes.filter(isLive).length, waiting: notes.filter((n) => n.status === "pending").length + held, working: p.kind === "you" ? [] : working };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [views, folders, cur.reviews, agents, projects, workdeskId],
  );
  const hereStat = stats(here);
  const startsWith = (["you", "workdesk"] as const).reduce((n, k) => n + stats({ kind: k }).notes, 0) + (hereFolder ? stats({ kind: "folder", folder: hereFolder.path }).notes : 0) + (hereTree ? hereStat.notes : 0);

  const ctx: PanelContext = {
    t,
    w,
    when,
    data,
    place: panelPlace,
    placeName,
    picked: !!picked,
    markFor: (note) => markOf(marks, note),
    given: (note) => ({ n: counts.get(noteKey(note)) ?? 0, of: agentIds.length }),
    usage: (note) => (note.filePath ? (data?.usage?.[note.filePath] ?? null) : null),
    selected,
    select: setSelected,
    act,
    toast: showToast,
    nameOf,
    taskLabel: (id) => {
      const task = taskById(id);
      return task ? w.task(task.n) : null;
    },
    openTask,
    openHistory: (id, ref) => focus.showHistory(id, ref),
    titleOf,
    reviews: cur.reviews,
    curator: cur.status,
    openCurator: () => setCurOpen(true),
    reload: () => {
      reload();
      cur.reload();
    },
  };

  const searching = query.trim().length > 0;
  useEffect(() => {
    rootRef.current?.querySelector(".mp-content")?.scrollTo({ top: 0 });
  }, [placeKey(here), view, searching]); // eslint-disable-line react-hooks/exhaustive-deps
  const note = findNote(allNotes, selected);

  // A note or session found by search, or named in History, opens in its own place.
  const placeOfNote = (scope: MemoryScope, at?: { folder: string | null; worktree: string | null }): Place => {
    if (scope === "you" || scope === "workdesk") return { kind: scope };
    const f = folders.find((x) => samePath(x.path, at?.folder) || samePath(x.resolved, at?.folder) || x.worktrees.some((tr) => samePath(tr.path, at?.worktree) || samePath(tr.resolved, at?.worktree)));
    if (!f) return here;
    const tree = scope === "worktree" ? f.worktrees.find((tr) => samePath(tr.path, at?.worktree) || samePath(tr.resolved, at?.worktree)) : null;
    return tree ? { kind: "worktree", folder: f.path, worktree: tree.path } : { kind: "folder", folder: f.path };
  };
  const openNoteAt = (filePath: string | null, p: Place) => {
    setPlace(p);
    setView("notes");
    setSel(null);
    setQuery("");
    setOnly(null);
    if (focus.history) focus.setLayer(null);
    setSelected(filePath);
  };

  const source: SearchSource = {
    you: anyData?.you ?? [],
    workdesk: anyData?.workdesk ?? [],
    folder: (f) => viewOf(f.path)?.folder ?? [],
    worktree: (f, tr) => (tr.resolved ? (viewOf(f.path)?.worktrees.find((x) => x.path === tr.resolved)?.notes ?? []) : []),
    history: list.snapshot?.items ?? [],
    fallbackOf,
  };

  const label = labelOf(here);
  const icon = here.kind === "you" ? <User size={16} /> : here.kind === "workdesk" ? <Monitor size={16} /> : here.kind === "folder" ? <Folder size={16} /> : <GitBranch size={16} />;
  const crumb = here.kind === "you" ? `${w.layer.you} · ${w.everyWorkdesk}` : here.kind === "workdesk" ? w.layer.workdesk : here.kind === "folder" ? `${w.layer.folder} · ${hereFolder?.path ?? ""}` : `${hereFolder?.name ?? ""} › ${w.layer.worktree}`;
  const historyHere = itemsIn(here);
  const head = (
    <div className="mp-phead">
      <div className="mp-crumb">{crumb}</div>
      <div className="mp-ptitle">
        <span className="mp-ptile" data-scope={here.kind} aria-hidden="true">{icon}</span>
        <h2>{label}<span className="mp-vw"> · {w.pl.tabs[view]}</span></h2>
        {hereStat.working.length > 0 && (
          <span className="mp-pwho" title={w.pl.workingNow(hereStat.working.map((a) => a.name))}>
            {hereStat.working.slice(0, 4).map((a) => (findAgentAdapter(a.type) ? <img key={a.id} src={agentIcon(a.type)} alt="" draggable={false} /> : null))}
            <small>{w.pl.workingNow(hereStat.working.map((a) => a.name))}</small>
          </span>
        )}
      </div>
      <div className="mp-vtabs" role="tablist" aria-label={w.pl.tabsLabel}>
        {(["notes", "history"] as const).map((v) => (
          <button key={v} type="button" role="tab" data-tab={v} aria-selected={view === v} tabIndex={view === v ? 0 : -1} onClick={() => showView(v)}
            onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); const next = v === "notes" ? "history" : "notes"; showView(next); (e.currentTarget.parentElement?.querySelector(`[data-tab="${next}"]`) as HTMLElement | null)?.focus(); } }}>
            {w.pl.tabs[v]}
            <span>{v === "notes" ? hereStat.notes : (historyHere?.length ?? "–")}</span>
          </button>
        ))}
      </div>
    </div>
  );

  const lead = here.kind === "you" ? w.pl.lead.you : here.kind === "workdesk" ? w.pl.lead.workdesk : here.kind === "folder" ? w.pl.lead.folder(label) : w.pl.lead.worktree(label);
  const gets: Array<{ p: Place; name: string; scope: MemoryScope }> = hereFolder
    ? [
        { p: { kind: "you" }, name: w.layer.you, scope: "you" },
        { p: { kind: "workdesk" }, name: w.layer.workdesk, scope: "workdesk" },
        { p: { kind: "folder", folder: hereFolder.path }, name: hereFolder.name, scope: "folder" },
        ...(hereTree ? [{ p: here, name: hereTree.name, scope: "worktree" as const }] : []),
      ]
    : [];
  const recent = itemsIn(here) ?? [];

  let main: ReactNode;
  if (searching)
    main = (
      <>
        <main className="mp-content mh-search" aria-label={w.pl.search}>
          <SearchEverywhere
            query={query}
            only={only}
            current={here}
            folders={folders}
            source={source}
            onOnly={setOnly}
            onPick={pick}
            onOpenNote={(n, at) => openNoteAt(n.filePath ?? null, at)}
            onOpenItem={(item, at) => { setPlace(at); setView("history"); setQuery(""); setOnly(null); setSel({ id: item.id, workdesk: item.workdesk, nonce: Date.now() }); }}
          />
        </main>
        <NoteReader note={null} />
      </>
    );
  else if (view === "history")
    main = (
      <PlaceHistory
        head={head}
        label={`${label} · ${w.pl.tabs.history}`}
        shared={shared}
        workdeskId={workdeskId}
        list={list}
        you={you}
        selection={sel}
        onSelect={setSel}
        onNote={(filePath, scope, notePlace) => openNoteAt(filePath, placeOfNote(scope, notePlace))}
      />
    );
  else
    main = (
      <>
        <main className="mp-content" aria-label={`${label} · ${w.pl.tabs.notes}`}>
          {head}
          <CuratorTidyBar key={workdeskId ?? ""} workdeskId={workdeskId} />
          {gets.length > 0 && (
            <div className="mp-gets">
              <span>{w.pl.gets}</span>
              {gets.map((g) => (
                <button key={placeKey(g.p)} type="button" className="mp-get" data-scope={g.scope} aria-current={placeKey(g.p) === placeKey(here) ? "true" : undefined} onClick={() => pick(g.p)}>
                  <i className="mp-dot" data-scope={g.scope} aria-hidden="true" />
                  {g.name}
                  <b>{stats(g.p).notes}</b>
                </button>
              ))}
            </div>
          )}
          <LayerPage layer={scopeOf(here)} agent={picked} lead={lead} />
          {here.kind === "folder" && hereFolder && hereFolder.worktrees.length > 0 && (
            <section className="mp-wtcards" aria-label={w.pl.worktreesTitle}>
              <div className="mp-shelf-h"><h3>{w.pl.worktreesTitle}</h3><span className="mp-n">{hereFolder.worktrees.length}</span></div>
              <div className="mp-wtgrid">
                {hereFolder.worktrees.map((tr) => {
                  const tp: Place = { kind: "worktree", folder: hereFolder.path, worktree: tr.path };
                  const st = stats(tp);
                  return (
                    <button key={tr.path} type="button" className="mp-wtcard" data-place={placeKey(tp)} onClick={() => pick(tp)}>
                      <GitBranch size={13} aria-hidden="true" />
                      <b>{tr.name}</b>
                      {st.working.length > 0 && <span className="mp-nwho">{st.working.slice(0, 3).map((a) => (findAgentAdapter(a.type) ? <img key={a.id} src={agentIcon(a.type)} alt="" draggable={false} /> : null))}</span>}
                      <small>{w.pl.worktreeNotes(st.notes)}{st.waiting > 0 && <> · <em>{w.pl.waitingCount(st.waiting)}</em></>}</small>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
          <RecentWork
            items={recent.slice(0, 3)}
            total={recent.length}
            place={here}
            onOpen={(item) => { setView("history"); setSelected(null); setSel({ id: item.id, workdesk: item.workdesk, nonce: Date.now() }); }}
            onAll={() => showView("history")}
          />
        </main>
        <NoteReader note={note} onClose={note ? () => setSelected(null) : undefined} />
      </>
    );

  const native = (here.kind === "folder" || here.kind === "worktree") && data ? (data.native.find((n) => n.notes.length > 0) ?? null) : null;
  const onlyName = only ? nameOfPlace(only, folders, w) : "";
  const reading = searching ? false : view === "history" ? !!sel : !!note;

  return (
    <PanelCtx.Provider value={ctx}>
      <div
        ref={rootRef}
        className="mp-root"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            findRef.current?.focus();
            findRef.current?.select();
          }
        }}
      >
        <header className="mp-head">
          <h1 className="mp-sr">{w.title}</h1>
          <label className="mp-find" data-chip={only ? "" : undefined}>
            <Search size={14} strokeWidth={1.8} aria-hidden="true" />
            {only && (
              <span className="mp-qchip" data-place={placeKey(only)}>
                {onlyName}
                <button type="button" aria-label={w.pl.removeChip(onlyName)} onClick={(e) => { e.preventDefault(); setOnly(null); findRef.current?.focus(); }}>
                  <X size={11} strokeWidth={2} />
                </button>
              </span>
            )}
            <input
              ref={findRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && (query || only)) {
                  e.stopPropagation();
                  setQuery("");
                  setOnly(null);
                } else if (e.key === "Backspace" && !query && only) setOnly(null);
              }}
              placeholder={only ? w.pl.findIn(onlyName) : w.pl.findPlaceholder}
              aria-label={only ? w.pl.findIn(onlyName) : w.pl.findPlaceholder}
            />
            {query ? (
              <button type="button" className="mp-find-x" aria-label={w.clearFind} onClick={() => { setQuery(""); setOnly(null); }}>
                <X size={13} strokeWidth={1.8} />
              </button>
            ) : (
              <kbd className="mp-kbd">⌘K</kbd>
            )}
          </label>
          <span className="mp-spacer" />
          {view === "notes" && !searching && (
            <label className="mp-seen" data-on={!!picked || undefined}>
              <Eye size={14} strokeWidth={1.7} aria-hidden="true" />
              <Dropdown value={focus.agentId ?? ""} onChange={(value) => pickAgent(value || null)} label={w.seen}
                options={[{ value: "", label: w.seen }, ...agents.map((a) => {
                  const b = briefs[a.id];
                  return { value: a.id, label: b ? w.agentOption(`${a.name} (${cliName(a.type)})`, when(b.at)) : w.agentNoBrief(`${a.name} (${cliName(a.type)})`) };
                })]} />
              {picked && (
                <button type="button" className="mp-seen-x" aria-label={w.stopShowing} title={w.stopShowing} onClick={() => focus.setAgent(null)}>
                  <X size={12} strokeWidth={1.8} />
                </button>
              )}
            </label>
          )}
          <CuratorControl open={curOpen} setOpen={setCurOpen} agents={agents} onChosen={(s) => (s ? cur.setStatus(s) : cur.reload())} />
        </header>
        {!views ? (
          <div className="mp-loading">{w.loading}</div>
        ) : (
          <div className="mp-body" data-view={searching ? "search" : view} data-reading={reading ? "" : undefined}>
            <PlacesNav place={here} onPick={pick} folders={folders} stats={stats} total={startsWith} native={native ? { cli: native.cli, notes: native.notes } : null} />
            {main}
          </div>
        )}
        {toast && (
          <div className="mp-toast" role="status" key={toast.id}>
            <span>{toast.message}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  const undo = toast.undo!;
                  setToast(null);
                  void undo();
                }}
              >
                {w.toast.undo}
              </button>
            )}
          </div>
        )}
      </div>
    </PanelCtx.Provider>
  );
}

/** What waits for the person on a workdesk: agents' held notes and the curator's suggestions. The rail's dot. */
export function useMemoryPendingCount(workdeskId: string | null): number {
  const [pending, setPending] = useState(0);
  const [held, setHeld] = useState(0);
  useEffect(() => {
    const api = window.feynest?.memory;
    if (!workdeskId || !api?.view) return;
    let alive = true;
    const load = () => {
      void api
        .view({ workdeskId })
        .then((data) => alive && setPending(data?.pending.length ?? 0))
        .catch(() => {});
      void window.feynest?.curator
        ?.reviews?.(workdeskId)
        .then((r) => alive && setHeld(r ? heldCount(r.items) : 0))
        .catch(() => {});
    };
    load();
    const off = api.onStoreChanged?.(load);
    const offCurator = window.feynest?.curator?.onChanged?.(load);
    return () => {
      alive = false;
      off?.();
      offCurator?.();
    };
  }, [workdeskId]);
  return pending + held;
}
