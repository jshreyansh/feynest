import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Eye, Search, X } from "lucide-react";
import type { CuratorReviews, CuratorSetupStatus } from "../../shared/curator";
import type { LaunchBrief, MemoryAction, MemoryNote, MemoryScope, MemoryViewData } from "../../shared/memory";
import { useT } from "../i18n/useT";
import { terminalName } from "../actions/terminalLookup";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { openTask } from "../tasks/taskActions";
import { taskById } from "../tasks/taskStore";
import { useAgents } from "../tasks/useAgents";
import { CuratorControl } from "./memory/CuratorControl";
import { LayerPage, SearchResults, type PickedAgent, type PlaceChoice } from "./memory/LayerPage";
import { HistoryView } from "./memory/HistoryView";
import { LayerStack } from "./memory/LayerStack";
import { useMemoryFocus } from "./memory/memoryFocus";
import { branchName, briefMarks, givenCounts, heldCount, LAYERS, markOf, noteKey, notesOfLayer, type PanelPlace } from "./memory/memoryModel";
import { findNote, NoteReader } from "./memory/NoteReader";
import { PanelCtx, type ActResult, type PanelContext } from "./memory/panelContext";
import { cliName, runnerName } from "./memory/parts";
import "./memory/memory.css";

/**
 * Tacit's memory, as layers: what every agent starts with, broadest at the
 * top (you, this workdesk, this folder, this branch). Pick a layer to read
 * it, a note to see why it exists and what happened to it, and an agent to
 * see which notes it started with. Suggestions wait on the layer they'd join
 * until you save or reject them.
 */
export type MemoryViewTarget = { mode: "workdesk"; workdeskId: string } | { mode: "folder"; folder: string; worktrees: string[] };

const same = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

function useMemoryData(request: { workdeskId: string | null; folder: string | null; worktrees: string[] }): { data: MemoryViewData | null; reload: () => void } {
  const [data, setData] = useState<MemoryViewData | null>(null);
  const key = `${request.workdeskId}|${request.folder}|${request.worktrees.join("|")}`;
  const generation = useRef(0);
  const reload = useCallback(() => {
    const api = window.tacit?.memory;
    if (!api?.view) return;
    const current = ++generation.current;
    void api
      .view({ workdeskId: request.workdeskId ?? undefined, folder: request.folder ?? undefined, worktrees: request.worktrees })
      .then((next) => { if (current === generation.current) setData(next); })
      .catch(() => { if (current === generation.current) setData(null); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    setData(null);
    reload();
    const off = window.tacit?.memory?.onStoreChanged?.(reload);
    return () => { ++generation.current; off?.(); };
  }, [reload]);
  return { data, reload };
}

function useCurator(workdeskId: string | null): { status: CuratorSetupStatus | null; reviews: CuratorReviews | null; reload: () => void; setStatus: (s: CuratorSetupStatus | null) => void } {
  const [status, setStatus] = useState<CuratorSetupStatus | null>(null);
  const [reviews, setReviews] = useState<CuratorReviews | null>(null);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const api = window.tacit?.curator;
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
    const offA = window.tacit?.curator?.onChanged?.(reload);
    const offB = window.tacit?.memory?.onStoreChanged?.(reload);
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
    const api = window.tacit?.memory;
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

  // Where the panel looks: one of the workdesk's folders, and one of its linked worktrees.
  const opened = target.mode === "folder" ? target.folder : null;
  const openedProject = opened ? (projects.find((p) => same(p.path, opened) || p.worktrees.some((x) => same(x.path, opened))) ?? null) : null;
  const [folderPath, setFolderPath] = useState<string | null>(() => openedProject?.path ?? opened ?? projects[0]?.path ?? null);
  const [branch, setBranch] = useState<string | null>(() => {
    const tree = openedProject?.worktrees.find((x) => opened && same(x.path, opened));
    return tree && !tree.isPrimary ? tree.path : null;
  });
  const project = folderPath ? (projects.find((p) => same(p.path, folderPath)) ?? null) : null;
  const linked = useMemo(() => (project ? project.worktrees.filter((x) => !x.isPrimary && !same(x.path, project.path)).map((x) => x.path) : target.mode === "folder" ? target.worktrees.filter((p) => !same(p, target.folder)) : []), [project, target]);
  const worktreePath = branch && linked.some((p) => same(p, branch)) ? branch : (linked[0] ?? null);

  const { data, reload } = useMemoryData({ workdeskId, folder: folderPath, worktrees: linked });
  const cur = useCurator(workdeskId);

  const place: PanelPlace = useMemo(() => {
    const tree = worktreePath && data ? (data.worktrees.find((x) => same(x.path, worktreePath) || branchName(x.path) === branchName(worktreePath))?.path ?? null) : null;
    return { workdeskId, folder: data?.folderPath ?? null, worktree: tree ?? data?.worktrees[0]?.path ?? null };
  }, [workdeskId, data, worktreePath]);

  const [history, setHistory] = useState(() => initialHistory || focus.history);
  const [layer, setLayer] = useState<MemoryScope>(() => focus.layer ?? (target.mode === "workdesk" ? "workdesk" : branch ? "worktree" : "folder"));
  // A new layer, or search, starts at its top.
  const contentRef = useRef<HTMLElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [curOpen, setCurOpen] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastId = useRef(0);
  const findRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (focus.layer) {
      setHistory(false);
      setLayer(focus.layer);
      focus.setLayer(null);
    }
  }, [focus.layer, focus]);

  useEffect(() => {
    if (focus.history) { setHistory(true); setSelected(null); }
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
    if (!a) return;
    const p = projects.find((x) => x.worktrees.some((tr) => same(tr.path, a.worktree)));
    if (p) {
      setFolderPath(p.path);
      const tr = p.worktrees.find((x) => same(x.path, a.worktree));
      if (tr && !tr.isPrimary) setBranch(tr.path);
    }
  };

  const showToast = useCallback((message: string, undo?: () => Promise<unknown>) => {
    toastId.current += 1;
    setToast({ id: toastId.current, message, undo });
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast((cur) => (cur?.id === toast.id ? null : cur)), toast.undo ? 8000 : 4500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const allNotes = useMemo(() => {
    const out: MemoryNote[] = LAYERS.flatMap((s) => notesOfLayer(data, s, place.worktree));
    for (const n of data?.native ?? []) out.push(...n.notes);
    return out;
  }, [data, place.worktree]);

  const act = useCallback(
    async (action: MemoryAction, done?: string, undo?: () => Promise<unknown>): Promise<ActResult> => {
      const api = window.tacit?.memory;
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
      if (["claude", "codex", "opencode", "antigravity", "gemini"].includes(head)) return cliName(head);
      return w.learned.someone;
    },
    [names, w],
  );

  const titleOf = useCallback(
    (scope: MemoryScope, name: string) => notesOfLayer(data, scope, place.worktree).find((n) => n.name === name)?.description ?? name.replace(/-/g, " "),
    [data, place.worktree],
  );

  const placeName: Record<MemoryScope, string> = {
    you: w.everyWorkdesk,
    workdesk: workdeskName,
    folder: project?.name ?? (place.folder ? branchName(place.folder) : w.noFolderPlace),
    worktree: place.worktree ? branchName(place.worktree) : w.noBranchPlace,
  };

  const ctx: PanelContext = {
    t,
    w,
    when,
    data,
    place,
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
    openHistory: (id, ref) => { setHistory(true); setSelected(null); focus.showHistory(id, ref); },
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
    contentRef.current?.scrollTo({ top: 0 });
  }, [layer, searching]);
  const note = findNote(allNotes, selected);
  const folders: PlaceChoice[] = projects.map((p) => ({ value: p.path, label: p.name }));
  const branches: PlaceChoice[] = linked.map((p) => ({ value: p, label: branchName(p) }));

  return (
    <PanelCtx.Provider value={ctx}>
      <div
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
          <label className="mp-find">
            <Search size={14} strokeWidth={1.8} aria-hidden="true" />
            <input
              ref={findRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              placeholder={history ? w.hv.find : w.find}
              aria-label={history ? w.hv.find : w.findLabel}
            />
            {query ? (
              <button type="button" className="mp-find-x" aria-label={w.clearFind} onClick={() => setQuery("")}>
                <X size={13} strokeWidth={1.8} />
              </button>
            ) : (
              <kbd className="mp-kbd">⌘K</kbd>
            )}
          </label>
          <span className="mp-spacer" />
          {!history && <label className="mp-seen" data-on={!!picked || undefined}>
            <Eye size={14} strokeWidth={1.7} aria-hidden="true" />
            <select value={focus.agentId ?? ""} onChange={(e) => pickAgent(e.target.value || null)} aria-label={w.seen}>
              <option value="">{w.seen}</option>
              {agents.map((a) => {
                const b = briefs[a.id];
                return (
                  <option key={a.id} value={a.id}>
                    {b ? w.agentOption(`${a.name} (${cliName(a.type)})`, when(b.at)) : w.agentNoBrief(`${a.name} (${cliName(a.type)})`)}
                  </option>
                );
              })}
            </select>
            {picked && (
              <button type="button" className="mp-seen-x" aria-label={w.stopShowing} title={w.stopShowing} onClick={() => focus.setAgent(null)}>
                <X size={12} strokeWidth={1.8} />
              </button>
            )}
          </label>}
          <CuratorControl open={curOpen} setOpen={setCurOpen} agents={agents} onChosen={(s) => (s ? cur.setStatus(s) : cur.reload())} />
        </header>
        {!data ? (
          <div className="mp-loading">{w.loading}</div>
        ) : (
          <div className="mp-body" data-reading={!history && note ? "" : undefined}>
            <LayerStack
              layer={layer}
              searching={searching}
              query={history ? "" : query}
              history={history}
              onHistory={() => { setHistory(true); setSelected(null); setQuery(""); focus.showHistory(); }}
              onPick={(s) => {
                setHistory(false);
                focus.setLayer(null);
                setSelected(null);
                setLayer(s);
                setQuery("");
              }}
            />
            {history ? <HistoryView workdeskId={workdeskId} query={query} focusId={focus.historyId} focusNonce={focus.historyNonce} focusRef={focus.historyRef} onNote={(filePath, scope, notePlace) => { if (notePlace?.folder) setFolderPath(notePlace.folder); if (notePlace?.worktree) setBranch(notePlace.worktree); setHistory(false); focus.setLayer(null); setLayer(scope); setSelected(filePath); setQuery(""); }} /> : <>
            <main ref={contentRef} className="mp-content" aria-label={searching ? w.everyLayer : w.layerOf(w.layer[layer])}>
              {searching ? (
                <SearchResults query={query.trim()} agent={picked} />
              ) : (
                <LayerPage
                  layer={layer}
                  agent={picked}
                  folders={folders}
                  folderValue={project?.path ?? null}
                  onFolder={(v) => {
                    setFolderPath(v);
                    setBranch(null);
                  }}
                  branches={branches}
                  branchValue={worktreePath}
                  onBranch={setBranch}
                />
              )}
            </main>
            <NoteReader note={note} onClose={note ? () => setSelected(null) : undefined} />
            </>}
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
    const api = window.tacit?.memory;
    if (!workdeskId || !api?.view) return;
    let alive = true;
    const load = () => {
      void api
        .view({ workdeskId })
        .then((data) => alive && setPending(data?.pending.length ?? 0))
        .catch(() => {});
      void window.tacit?.curator
        ?.reviews?.(workdeskId)
        .then((r) => alive && setHeld(r ? heldCount(r.items) : 0))
        .catch(() => {});
    };
    load();
    const off = api.onStoreChanged?.(load);
    const offCurator = window.tacit?.curator?.onChanged?.(load);
    return () => {
      alive = false;
      off?.();
      offCurator?.();
    };
  }, [workdeskId]);
  return pending + held;
}
