import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, FolderOpen, GitBranch, Layers, MoreHorizontal, Search, Trash2, Inbox } from "lucide-react";
import { KIND_GROUPS, type ArtifactSummary, type KindGroup } from "../../shared/artifacts";
import { formatFileSize } from "../../shared/file-tiles";
import { useT } from "../i18n/useT";
import { useArtifacts } from "../stores/artifactsStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { ArtifactGlyph, agoWords, editorName } from "./ArtifactFrame";
import { openArtifact, revealArtifact, showArtifactOnCanvas, trashArtifact } from "./artifactActions";
import "../components/memory/memory.css";
import "../components/memory/places.css";
import "./artifacts.css";

/** Where the page looks: every place, one folder or worktree, or what isn't in one. */
type Pick = { kind: "all" } | { kind: "folder"; path: string } | { kind: "none" };
type Sort = "recent" | "name" | "size";

const norm = (p: string) => p.replace(/\/+$/, "");
const same = (a: string, b: string) => norm(a) === norm(b);

function inPick(a: ArtifactSummary, pick: Pick): boolean {
  if (pick.kind === "all") return true;
  if (pick.kind === "none") return a.place.kind === "none";
  return a.place.kind === "folder" && same(a.place.folder, pick.path);
}

/**
 * The Artifacts page (piece 9), laid out like Memory's places page: places
 * on the left (All, each folder and its worktrees, Not in a folder), the
 * artifacts there on the right as cards. `place` opens it on one folder
 * or worktree; null, on All.
 */
export function ArtifactsView({ place }: { place: string | null }) {
  const t = useT();
  const w = t.art;
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const { list, loaded } = useArtifacts(workdeskId);
  const projects = useProjectStore((s) => s.projects);
  const [pick, setPick] = useState<Pick>(place ? { kind: "folder", path: place } : { kind: "all" });
  const [kind, setKind] = useState<KindGroup | "all">("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<Sort>("recent");
  const findRef = useRef<HTMLInputElement | null>(null);

  const folders = useMemo(
    () =>
      projects.map((p) => ({
        path: p.path,
        name: p.name,
        worktrees: p.worktrees.filter((x) => !x.isPrimary && !same(x.path, p.path)).map((x) => ({ path: x.path, name: x.name || x.path.split("/").pop() || x.path })),
      })),
    [projects],
  );
  const count = (p: Pick) => list.filter((a) => inPick(a, p)).length;
  // Something placed in a folder this workdesk no longer lists still shows under All.
  const noneCount = count({ kind: "none" });

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const kinds = kind === "all" ? null : (KIND_GROUPS[kind] as readonly string[]);
    const out = list.filter(
      (a) =>
        inPick(a, pick) &&
        (!kinds || kinds.includes(a.manifest.kind)) &&
        (!q || a.manifest.title.toLowerCase().includes(q) || a.dir.toLowerCase().includes(q)),
    );
    return out.sort((x, y) =>
      sort === "name" ? x.manifest.title.localeCompare(y.manifest.title) : sort === "size" ? y.manifest.size - x.manifest.size : y.modified - x.modified,
    );
  }, [list, pick, kind, query, sort]);

  const pickName =
    pick.kind === "all"
      ? w.all
      : pick.kind === "none"
        ? w.none
        : (folders.find((f) => same(f.path, pick.path))?.name ??
          folders.flatMap((f) => f.worktrees).find((x) => same(x.path, pick.path))?.name ??
          pick.path.split("/").pop() ??
          pick.path);
  const isOn = (p: Pick) => p.kind === pick.kind && (p.kind !== "folder" || (pick.kind === "folder" && same(p.path, pick.path)));

  return (
    <div
      className="mp-root art-page"
      data-artifacts-page=""
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          findRef.current?.focus();
          findRef.current?.select();
        }
      }}
    >
      <div className="art-pbody">
        <aside className="mp-nav" aria-label={w.places}>
          <div className="mp-nlist">
            <PlaceRow scope="workdesk" on={isOn({ kind: "all" })} icon={<Layers size={14} />} name={w.all} sub={w.allSub} n={list.length} onPick={() => setPick({ kind: "all" })} />
            <div className="mp-nsec"><span>{w.folders}</span><small>{folders.length}</small></div>
            {folders.map((f) => (
              <div key={f.path} className="mp-nfolder">
                <PlaceRow scope="folder" on={isOn({ kind: "folder", path: f.path })} icon={<Folder size={14} />} name={f.name} sub={tilde(f.path)} n={count({ kind: "folder", path: f.path })} onPick={() => setPick({ kind: "folder", path: f.path })} />
                {f.worktrees.map((x) => (
                  <PlaceRow key={x.path} scope="worktree" indent on={isOn({ kind: "folder", path: x.path })} icon={<GitBranch size={13} />} name={x.name} n={count({ kind: "folder", path: x.path })} onPick={() => setPick({ kind: "folder", path: x.path })} />
                ))}
              </div>
            ))}
            <div className="mp-nsec"><span>{w.elsewhere}</span></div>
            <PlaceRow scope="you" on={isOn({ kind: "none" })} icon={<Inbox size={14} />} name={w.none} sub={w.noneSub} n={noneCount} onPick={() => setPick({ kind: "none" })} />
          </div>
          <p className="mp-hint art-placeshint">{w.placesHint}</p>
        </aside>
        <section className="art-main" aria-label={pickName}>
          <header className="art-head">
            <div className="art-htitle">
              <b>{pickName}</b>
              <small>{w.count(shown.length)}</small>
            </div>
            <label className="art-search">
              <Search size={13} aria-hidden="true" />
              <input ref={findRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={w.search} aria-label={w.search} data-artifacts-search="" />
            </label>
            <label className="art-sort">
              <span className="mp-sr">{w.sort}</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label={w.sort}>
                {(Object.keys(w.sorts) as Sort[]).map((k) => <option key={k} value={k}>{w.sorts[k]}</option>)}
              </select>
            </label>
          </header>
          <div className="art-chips" role="toolbar" aria-label={w.kinds.all}>
            {(["all", ...Object.keys(KIND_GROUPS)] as Array<KindGroup | "all">).map((k) => (
              <button key={k} type="button" className="art-chip" aria-pressed={kind === k} onClick={() => setKind(k)}>{w.kinds[k]}</button>
            ))}
          </div>
          {!loaded ? (
            <p className="mp-hint art-state" role="status">{w.loading}</p>
          ) : list.length === 0 ? (
            <div className="art-state"><b>{w.empty}</b><p className="mp-hint">{w.emptyHint}</p></div>
          ) : shown.length === 0 ? (
            <div className="art-state"><b>{w.noMatch}</b><p className="mp-hint">{w.noMatchHint}</p></div>
          ) : (
            <div className="art-grid">
              {shown.map((a) => <Card key={a.key} a={a} workdeskId={workdeskId} />)}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function PlaceRow({ scope, on, icon, name, sub, n, indent, onPick }: { scope: string; on: boolean; icon: React.ReactNode; name: string; sub?: string; n: number; indent?: boolean; onPick: () => void }) {
  return (
    <div className="mp-nrow" data-kind={scope} data-on={on || undefined} data-indent={indent || undefined}>
      <span className="mp-ncaret-gap" />
      <button type="button" className="mp-npick" aria-current={on ? "page" : undefined} onClick={onPick}>
        <span className="mp-nti" data-scope={scope} aria-hidden="true">{icon}</span>
        <span className="mp-nname">
          <b>{name}</b>
          {sub && <small>{sub}</small>}
        </span>
        <span className="mp-ncnt">{n || "–"}</span>
      </button>
    </div>
  );
}

function Card({ a, workdeskId }: { a: ArtifactSummary; workdeskId: string | null }) {
  const t = useT();
  const w = t.art;
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setMenu(false); } };
    window.addEventListener("mousedown", off);
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("mousedown", off); window.removeEventListener("keydown", esc, true); };
  }, [menu]);
  const m = a.manifest;
  const who = editorName(a, w.person);
  const where = a.place.kind === "folder" ? (a.place.branch ? `${a.place.label} · ${a.place.branch}` : a.place.label) : w.none;
  return (
    <article className="art-card" data-artifact-card={a.key}>
      <button type="button" className="art-thumb" onClick={() => openArtifact(a)} aria-label={`${w.open} ${m.title}`}>
        {a.thumbnail ? <img src={a.thumbnail} alt="" draggable={false} loading="lazy" /> : <span className="art-thumb-none"><ArtifactGlyph size={22} /></span>}
        {a.unsaved && <i className="art-unsaved" title={w.unsavedHint} />}
      </button>
      <div className="art-cbody">
        <div className="art-ctitle">
          <b title={m.title}>{m.title}</b>
          <span className="art-badge">{w.kindBadge(m.kind)}</span>
        </div>
        <small className="art-cmeta">{formatFileSize(m.size)} · {w.versionN(m.version)} · {w.edited(agoWords(a.modified, Date.now(), w.ago), who)}</small>
        <small className="art-cwhere" title={a.dir}>{where}</small>
        <div className="art-cacts">
          <button type="button" className="mp-btn" data-size="sm" data-tone="primary" onClick={() => openArtifact(a)} data-artifact-open="">{w.open}</button>
          <button type="button" className="mp-btn" data-size="sm" onClick={() => showArtifactOnCanvas(a)} data-artifact-canvas="">{w.showOnCanvas}</button>
          <span className="flex-1" />
          <div className="art-menuwrap" ref={menuRef}>
            <button type="button" className="mp-btn" data-size="sm" data-tone="quiet" aria-label={w.more} aria-expanded={menu} onClick={() => setMenu((v) => !v)} data-artifact-more="">
              <MoreHorizontal size={14} aria-hidden="true" />
            </button>
            {menu && (
              <div className="art-menu" role="menu">
                <button type="button" role="menuitem" onClick={() => { setMenu(false); revealArtifact(a); }}><FolderOpen size={13} aria-hidden="true" />{w.reveal}</button>
                <button type="button" role="menuitem" data-tone="danger" data-artifact-trash="" onClick={() => { setMenu(false); void trashArtifact(a, workdeskId); }}><Trash2 size={13} aria-hidden="true" />{w.trash}</button>
              </div>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

function tilde(p: string): string {
  const home = /^\/Users\/[^/]+/.exec(p)?.[0];
  return home ? `~${p.slice(home.length)}` : p;
}
