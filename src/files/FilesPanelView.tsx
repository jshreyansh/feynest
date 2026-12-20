import { type DragEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, ChevronRight, Columns3, Grid2X2, List, Search, X } from "lucide-react";
import { PebbleIcon, finderIconName } from "../icons/pebbles/PebbleIcon";
import { openFileInView } from "../actions/openSession";
import { useGitStatus } from "../hooks/useGitStatus";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { confirmAsync } from "../components/ui/confirmAsync";
import { useEditorItems } from "../editors/useEditorItems";
import { showFileOnCanvasFromAnywhere } from "./fileTileActions";
import { AudioPreview, CantPreview, HoverVideo, ImagePreview, MissingFile, PdfPreview, TextPreview } from "./FilePreview";
import { useFileInfo } from "./useFileInfo";
import { fileTileKindByName, formatFileSize } from "../../shared/file-tiles";
import { childPath, columnPaths, FILES_PREFERENCES_KEY, kindLabel, navigateHistory, openFolders, parseFilesPreferences, withoutDropNoOps, validEntryName, visibleEntries, type FileEntry, type SortField } from "./filesPanelModel";
import { normalizeFilesRoot, sanitizeFilesPanelState, useFilesPanelStore, type FilesPanelSessionState } from "./filesPanelStore";
import "./filesPanel.css";

const itemCount = (n: number) => `${n} ${n === 1 ? "item" : "items"}`;

function readPreferences() { try { return parseFilesPreferences(localStorage.getItem(FILES_PREFERENCES_KEY)); } catch { return parseFilesPreferences(null); } }

export function FilesPanelView({ root }: { root: string }) {
  const rootKey = normalizeFilesRoot(root);
  const [prefs, setPrefs] = useState(readPreferences);
  const storedSession = useFilesPanelStore((s) => s.byRoot[rootKey]);
  const session = useMemo(() => sanitizeFilesPanelState(rootKey, storedSession), [rootKey, storedSession]);
  const { navigation, selected, query, changedOnly } = session;
  const current = navigation.history[navigation.index];
  const expanded = useMemo(() => new Set(session.expanded), [session.expanded]);
  const updateSession = useCallback(
    (updater: (prev: FilesPanelSessionState) => FilesPanelSessionState) => {
      useFilesPanelStore.getState().updateRoot(rootKey, updater);
    },
    [rootKey],
  );
  const setNavigation = useCallback(
    (next: FilesPanelSessionState["navigation"] | ((prev: FilesPanelSessionState["navigation"]) => FilesPanelSessionState["navigation"])) =>
      updateSession((prev) => ({
        ...prev,
        navigation: typeof next === "function" ? next(prev.navigation) : next,
      })),
    [updateSession],
  );
  const setExpanded = useCallback(
    (next: Set<string> | ((prev: Set<string>) => Set<string>)) =>
      updateSession((prev) => ({
        ...prev,
        expanded: [...(typeof next === "function" ? next(new Set(prev.expanded)) : next)],
      })),
    [updateSession],
  );
  const setSelected = useCallback(
    (next: string | null | ((prev: string | null) => string | null)) =>
      updateSession((prev) => ({
        ...prev,
        selected: typeof next === "function" ? next(prev.selected) : next,
      })),
    [updateSession],
  );
  const setQuery = useCallback(
    (next: string | ((prev: string) => string)) =>
      updateSession((prev) => ({
        ...prev,
        query: typeof next === "function" ? next(prev.query) : next,
      })),
    [updateSession],
  );
  const setChangedOnly = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) =>
      updateSession((prev) => ({
        ...prev,
        changedOnly: typeof next === "function" ? next(prev.changedOnly) : next,
      })),
    [updateSession],
  );
  const [revision, setRevision] = useState(0);
  const [directories, setDirectories] = useState<Record<string, FileEntry[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const browserRef = useRef<HTMLDivElement>(null);
  const [ignored, setIgnored] = useState<string[]>([]);
  const [watchError, setWatchError] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; directory: boolean } | null>(null);
  const [edit, setEdit] = useState<{ kind: "file" | "folder" | "rename"; parent: string; path?: string; name: string } | null>(null);
  const [actionError, setActionError] = useState("");
  const editorItems = useEditorItems();
  const git = useGitStatus(root);
  useEffect(() => {
    let cancelled = false;
    // Collapsed: ignored folders by name, not every file in them (node_modules alone is tens of thousands).
    void window.feynest.fs.listIgnoredFiles(root, { collapsed: true }).then(paths => { if (!cancelled) setIgnored(paths); }).catch(() => {});
    return () => { cancelled = true; };
  }, [root, git.changedFiles, git.stagedFiles]);
  const statuses = useMemo(() => new Map([...git.stagedFiles, ...git.changedFiles].map(f => [f.path, f.status])), [git.stagedFiles, git.changedFiles]);
  const changed = useMemo(() => new Set(statuses.keys()), [statuses]);
  const ignoredSet = useMemo(() => new Set(ignored.map(path => path.replace(/\/$/, ""))), [ignored]);
  const changedFolders = useMemo(() => {
    const folders = new Set<string>();
    for (const path of changed) {
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    }
    return folders;
  }, [changed]);
  // Only folders on screen are listed and watched: a collapsed parent's, or a
  // deleted folder's, expanded children are not.
  const paths = useMemo(() => [...new Set([...columnPaths(root, current), ...(prefs.view === "list" ? openFolders(current, expanded, (dir, name) => directories[dir]?.some(e => e.isDirectory && e.name === name)) : [])])], [root, current, expanded, prefs.view, directories]);
  const pathsKey = JSON.stringify(paths);
  const pathsRef = useRef(paths);
  pathsRef.current = paths;
  useEffect(() => {
    const el = browserRef.current;
    // Scroll only this panel: scrollIntoView would also move the pane's ancestors.
    if (prefs.view === "columns" && el) el.scrollLeft = el.scrollWidth;
  }, [current, prefs.view]);
  const navigate = (path: string) =>
    updateSession((prev) => ({
      ...prev,
      navigation: navigateHistory(prev.navigation.history, prev.navigation.index, path),
      selected: null,
      expanded: [],
    }));
  const refresh = useCallback(() => setRevision(n => n + 1), []);
  useEffect(() => { try { localStorage.setItem(FILES_PREFERENCES_KEY, JSON.stringify(prefs)); } catch { /* Private/blocked storage. */ } }, [prefs]);
  // One folder's listing; a later load of the same folder always wins.
  const mounted = useRef(true);
  const loads = useRef(new Map<string, number>());
  const load = useCallback((path: string) => {
    const n = (loads.current.get(path) ?? 0) + 1;
    loads.current.set(path, n);
    const latest = () => mounted.current && loads.current.get(path) === n;
    void window.feynest.fs.listDir(path).then(result => {
      if (!latest()) return;
      setDirectories(d => ({ ...d, [path]: "entries" in result ? result.entries : [] }));
      setErrors(e => ({ ...e, [path]: "error" in result ? result.error : "" }));
    }).catch(error => { if (latest()) setErrors(e => ({ ...e, [path]: String(error) })); });
  }, []);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { for (const path of paths) load(path); }, [pathsKey, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  // Watches follow the folders on screen one by one, so opening a folder
  // doesn't drop and restart every other watch. Main counts users per folder:
  // a watch that didn't start is never released.
  const watches = useRef(new Map<string, Promise<boolean>>());
  const failedWatches = useRef(new Set<string>());
  useEffect(() => {
    // Refresh retries watches that failed; main already let go of them.
    setWatchError("");
    for (const path of failedWatches.current) watches.current.delete(path);
    failedWatches.current.clear();
    const next = new Set(paths);
    for (const [path, started] of watches.current) {
      if (next.has(path)) continue;
      watches.current.delete(path);
      void started.then(ok => { if (ok) void window.feynest.fs.unwatchDir(path, false).catch(() => {}); });
    }
    for (const path of next) {
      if (watches.current.has(path)) continue;
      const started = window.feynest.fs.watchDir(path, false).then(result => {
        if (!result.ok && watches.current.get(path) === started) { failedWatches.current.add(path); if (mounted.current) setWatchError(result.message); }
        return result.ok;
      }, error => {
        if (watches.current.get(path) === started) { failedWatches.current.add(path); if (mounted.current) setWatchError(String(error)); }
        return false;
      });
      watches.current.set(path, started);
    }
  }, [pathsKey, revision]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const watched = watches.current;
    return () => {
      for (const [path, started] of watched) void started.then(ok => { if (ok) void window.feynest.fs.unwatchDir(path, false).catch(() => {}); });
      watched.clear();
    };
  }, []);
  useEffect(() => {
    // Every watcher in the app reports here; reload just the folder that changed, if it's on screen.
    const off = window.feynest.fs.onDirChanged(dir => { if (pathsRef.current.includes(dir)) load(dir); });
    const offFailed = window.feynest.fs.onWatchFailed(failures => {
      const failure = failures.find(f => !f.recursive && watches.current.has(f.dirPath));
      if (!failure) return;
      // Main closed it with its users; don't release it again later.
      watches.current.set(failure.dirPath, Promise.resolve(false));
      failedWatches.current.add(failure.dirPath);
      setWatchError(failure.message);
    });
    return () => { off(); offFailed(); };
  }, [load]);
  const entries = (path: string) => visibleEntries(directories[path] ?? [], prefs, query, changedOnly ? changed : undefined, path === root ? "" : path.slice(root.length + 1) + "/");
  const run = async (action: () => Promise<unknown>) => { try { await action(); setActionError(""); refresh(); } catch (e) { setActionError(String(e)); } };
  const dropFiles = (event: DragEvent, directory: string) => {
    event.preventDefault();
    event.stopPropagation();
    const internal = event.dataTransfer.getData("application/x-feynest-file");
    const dropped = internal ? internal.split("\n").filter(Boolean) : Array.from(event.dataTransfer.files).map(file => window.feynest.fs.getFilePath(file)).filter(Boolean);
    // Letting go where a drag started (or into its own folder) is not a copy.
    const sources = withoutDropNoOps(dropped, directory);
    if (!sources.length) return;
    void run(async () => {
      const result = await window.feynest.fs.copy(sources, directory);
      if (result.skipped.length) throw new Error(`Already exists: ${result.skipped.join(", ")}`);
    });
  };
  const sort = (field: SortField) => setPrefs(p => ({ ...p, sort: field, descending: p.sort === field ? !p.descending : false }));
  const activate = (entry: FileEntry, path: string) => {
    if (!entry.isDirectory) { setSelected(path); return; }
    setSelected(null);
    if (prefs.view === "list") setExpanded(old => { const next = new Set(old); if (next.has(path)) next.delete(path); else next.add(path); return next; });
    else navigate(path);
  };
  const row = (entry: FileEntry, parent: string, depth = 0) => {
    const path = childPath(parent, entry.name);
    const relativePath = path.slice(root.length + 1);
    const isIgnored = relativePath.split("/").some((_, i, parts) => ignoredSet.has(parts.slice(0, i + 1).join("/")));
    const status = statuses.get(path.slice(root.length + 1)) ?? (entry.isDirectory && changedFolders.has(relativePath) ? "M" : "");
    return <div key={path}>
      <button type="button" className={`fp-entry fp-${prefs.view}-entry ${selected === path || current === path || (prefs.view === "columns" && current.startsWith(path + "/")) ? "is-selected" : ""}`} title={path} onClick={() => activate(entry, path)} onDoubleClick={() => entry.isDirectory ? navigate(path) : openFileInView(path)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (entry.isDirectory) navigate(path); else openFileInView(path); } }} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, path, directory: entry.isDirectory }); }} onDragOver={e => { if (entry.isDirectory) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }} onDrop={e => dropFiles(e, entry.isDirectory ? path : parent)} draggable onDragStart={e => { e.dataTransfer.setData("text/plain", path); e.dataTransfer.setData("application/x-feynest-file", path); }}>
        <span className="fp-name" style={{ paddingLeft: depth * 18 }}>
          {prefs.view === "grid" ? <Thumbnail path={path} entry={entry} /> : <>{entry.isDirectory && prefs.view === "list" && <ChevronRight size={11} className={expanded.has(path) ? "fp-expanded" : ""} />}<PebbleIcon still size={16} name={finderIconName(entry.name, entry.isDirectory, prefs.view === "list" ? expanded.has(path) : current === path || current.startsWith(path + "/"))} /></>}
          <span className="fp-filename">{entry.name}{entry.isSymlink && <span title="Symbolic link"> ↗</span>}</span>
          {isIgnored && !status && <span className="fp-ignored" title="Ignored by git">ignored</span>}
          {status && <span className="fp-status" title={`Git: ${status}`}>{status}</span>}
        </span>
        {prefs.view === "list" && <><span>{kindLabel(entry)}</span><span>{entry.isDirectory ? "—" : formatFileSize(entry.size)}</span><span>{new Date(entry.mtimeMs).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span></>}
        {prefs.view === "columns" && entry.isDirectory && <ChevronRight size={12} />}
        {prefs.view === "grid" && <span className="fp-grid-detail">{entry.isDirectory ? "Folder" : formatFileSize(entry.size)}</span>}
      </button>
      {prefs.view === "list" && entry.isDirectory && expanded.has(path) && renderDirectory(path, depth + 1)}
    </div>;
  };
  const renderDirectory = (path: string, depth = 0): React.ReactNode => {
    if (errors[path]) return <p className="fp-message" role="alert">{errors[path]}</p>;
    if (!directories[path]) return <p className="fp-message">Loading…</p>;
    const shown = entries(path);
    if (shown.length === 0) return <p className="fp-message">{query || changedOnly ? "No matching files" : "This folder is empty"}</p>;
    return <>{shown.map(entry => row(entry, path, depth))}</>;
  };
  const startCreate = (kind: "file" | "folder", parent = current) => { setEdit({ kind, parent, name: "" }); setMenu(null); };
  const actions = (path: string): MenuItem[] => [
    { label: "Copy path", onClick: () => void run(() => navigator.clipboard.writeText(path)) },
    { label: "Reveal in Finder", onClick: () => void run(() => window.feynest.fs.reveal(path)) },
    ...editorItems({ path }),
  ];
  const menuItems: MenuItem[] = menu ? [
    { label: "Open", onClick: () => menu.directory ? navigate(menu.path) : openFileInView(menu.path) },
    ...(!menu.directory ? [{ label: "Show on canvas", onClick: () => showFileOnCanvasFromAnywhere(menu.path) }] : []),
    { type: "separator" },
    { label: "New file", onClick: () => startCreate("file", menu.directory ? menu.path : current) },
    { label: "New folder", onClick: () => startCreate("folder", menu.directory ? menu.path : current) },
    ...actions(menu.path),
    ...(menu.path === root ? [] : [
      { type: "separator" as const },
      { label: "Rename…", onClick: () => { setEdit({ kind: "rename", parent: current, path: menu.path, name: menu.path.split("/").pop()! }); setMenu(null); } },
      { label: "Delete…", danger: true, onClick: () => { const path = menu.path; setMenu(null); void confirmAsync({ title: `Delete ${path.split("/").pop()}?`, body: "This removes the item from disk. This cannot be undone.", confirmLabel: "Delete", confirmTone: "danger", focusCancel: true }).then(ok => { if (ok) void run(async () => { await window.feynest.fs.delete(path); if (current === path || current.startsWith(path + "/")) navigate(path.slice(0, path.lastIndexOf("/"))); setSelected(null); setExpanded(open => new Set([...open].filter(p => p !== path && !p.startsWith(path + "/")))); }); }); } },
    ]),
  ] : [];
  return <section className="files-panel" aria-label="Files" onKeyDown={e => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    if (edit) setEdit(null);
    else if (query) setQuery("");
    else if (selected && prefs.view !== "columns") setSelected(null);
    else return;
    e.preventDefault();
  }}>
    <div className="fp-toolbar">
      <div className="fp-navigation"><button title="Back" aria-label="Back" disabled={navigation.index === 0} onClick={() => { setNavigation(n => ({ ...n, index: n.index - 1 })); setSelected(null); }}><ArrowLeft size={15} /></button><button title="Forward" aria-label="Forward" disabled={navigation.index === navigation.history.length - 1} onClick={() => { setNavigation(n => ({ ...n, index: n.index + 1 })); setSelected(null); }}><ArrowRight size={15} /></button></div>
      <nav className="fp-breadcrumbs" aria-label="Folder breadcrumbs">{columnPaths(root, current).map(path => <button key={path} onClick={() => navigate(path)} title={path}>{path.split("/").pop() || "/"}<ChevronRight size={11} /></button>)}</nav>
      <div className="fp-views" aria-label="File views">{([['list', List], ['columns', Columns3], ['grid', Grid2X2]] as const).map(([view, Icon]) => <button key={view} title={view} aria-label={`${view[0].toUpperCase() + view.slice(1)} view`} aria-pressed={prefs.view === view} onClick={() => setPrefs(p => ({ ...p, view }))}><Icon size={15} /></button>)}</div>
      <label className="fp-search"><Search size={13} /><input aria-label="Search files in visible folders" placeholder="Search files…" value={query} onChange={e => setQuery(e.target.value)} /></label>
    </div>
    <div className="fp-filters"><button aria-pressed={changedOnly} onClick={() => setChangedOnly(v => !v)}>Changed only <span>{changed.size}</span></button><label><input type="checkbox" checked={prefs.showHidden} onChange={e => setPrefs(p => ({ ...p, showHidden: e.target.checked }))} /> Show hidden</label><span className="fp-spacer" /><label>Sort <select aria-label="Sort files" value={prefs.sort} onChange={e => setPrefs(p => ({ ...p, sort: e.target.value as SortField }))}><option value="name">Name</option><option value="kind">Kind</option><option value="size">Size</option><option value="mtimeMs">Modified</option></select></label><button aria-label="Reverse sort order" onClick={() => setPrefs(p => ({ ...p, descending: !p.descending }))}>{prefs.descending ? "↓" : "↑"}</button><button onClick={() => startCreate("file")}>+ File</button><button onClick={() => startCreate("folder")}>+ Folder</button></div>
    {(actionError || watchError) && <div className="fp-message" role="alert">{actionError || watchError}<button onClick={refresh}>Refresh</button></div>}
    {edit && <form className="fp-edit" onSubmit={e => { e.preventDefault(); if (!validEntryName(edit.name)) return; void run(async () => { if (edit.kind === "rename") {
        await window.feynest.fs.rename(edit.path!, edit.name);
        const oldPath = edit.path!;
        const nextPath = childPath(oldPath.slice(0, oldPath.lastIndexOf("/")), edit.name);
        const renamed = (path: string) => path === oldPath || path.startsWith(oldPath + "/") ? nextPath + path.slice(oldPath.length) : path;
        setNavigation(n => ({ ...n, history: n.history.map(renamed) }));
        setExpanded(paths => new Set([...paths].map(renamed)));
        setSelected(path => path ? renamed(path) : null);
      } else if (edit.kind === "folder") await window.feynest.fs.mkdir(edit.parent, edit.name); else await window.feynest.fs.createFile(edit.parent, edit.name); setEdit(null); }); }}><label>{edit.kind === "rename" ? "Rename" : `New ${edit.kind}`} <input autoFocus aria-label="Item name" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} /></label><button type="submit" disabled={!validEntryName(edit.name)}>Save</button><button type="button" onClick={() => setEdit(null)}>Cancel</button></form>}
    <div className="fp-body">
      <div ref={browserRef} className={`fp-browser fp-${prefs.view}`} onDragOver={e => { if (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes("application/x-feynest-file")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }} onDrop={e => dropFiles(e, current)} onContextMenu={e => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, path: current, directory: true }); }}>
        {prefs.view === "columns" ? columnPaths(root, current).map(path => <div className="fp-column" key={path} onDrop={e => dropFiles(e, path)}><div className="fp-column-heading">{path.split("/").pop()}</div>{renderDirectory(path)}</div>) : <div className="fp-directory">{prefs.view === "list" && <div className="fp-list-heading">{([["name", "Name"], ["kind", "Kind"], ["size", "Size"], ["mtimeMs", "Modified"]] as const).map(([field, label]) => <button key={field} onClick={() => sort(field)}>{label}{prefs.sort === field ? prefs.descending ? " ↓" : " ↑" : ""}</button>)}</div>}{renderDirectory(current)}</div>}
      </div>
      {selected ? <LivePreview key={selected} path={selected} dismiss={prefs.view !== "columns" ? () => setSelected(null) : undefined} /> : prefs.view === "columns" && <aside className="fp-preview fp-preview-empty">Select a file to preview</aside>}
    </div>
    <footer className="fp-footer"><span>{itemCount(entries(current).length)}{selected ? ` · ${selected.split("/").pop()}` : ""}</span><span className="fp-spacer" /><span>Single-click to preview · Double-click to open</span></footer>
    {menu && createPortal(<ContextMenu x={menu.x} y={menu.y} items={menuItems.map(item => item.type === "separator" || item.type === "label" ? item : { ...item, onClick: () => { item.onClick(); setMenu(null); } })} onClose={() => setMenu(null)} />, document.body)}
  </section>;
}

function Thumbnail({ path, entry }: { path: string; entry: FileEntry }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string>();
  const kind = fileTileKindByName(path);
  useEffect(() => {
    if (entry.isDirectory || !["image", "video", "pdf"].includes(kind ?? "")) return;
    let cancelled = false;
    const observer = new IntersectionObserver(records => { if (!records.some(r => r.isIntersecting)) return; observer.disconnect(); void window.feynest.fs.thumbnail(path, 160).then(result => { if (!cancelled) setUrl(result.ok ? result.dataUrl : undefined); }).catch(() => {}); });
    if (ref.current) observer.observe(ref.current);
    return () => { cancelled = true; observer.disconnect(); };
  }, [path, entry.mtimeMs, entry.isDirectory, kind]);
  return <span className="fp-thumbnail" ref={ref}>{url ? <img src={url} alt="" /> : <PebbleIcon still size={48} name={finderIconName(entry.name, entry.isDirectory)} />}{!entry.isDirectory && kind === "video" && <span className="fp-play-badge" aria-label="Video">▶</span>}</span>;
}

function LivePreview({ path, dismiss }: { path: string; dismiss?: () => void }) {
  const { info } = useFileInfo(path);
  const preview = !info ? <div className="fp-message">Loading preview…</div> : !info.ok ? <MissingFile path={path} /> : info.kind === "image" ? <ImagePreview info={info} path={path} /> : info.kind === "video" ? <HoverVideo info={info} /> : info.kind === "audio" ? <AudioPreview info={info} path={path} /> : info.kind === "pdf" ? <PdfPreview info={info} path={path} /> : info.kind === "text" ? <TextPreview path={path} info={info} editable={false} /> : <CantPreview path={path} info={info} />;
  return <aside className="fp-preview" aria-label="Live file preview"><header><span title={path}>{path.split("/").pop()}</span>{dismiss && <button aria-label="Close preview" onClick={dismiss}><X size={14} /></button>}</header><div className="fp-preview-content">{preview}</div><div className="fp-metadata"><strong>{path.split("/").pop()}</strong><span>{info?.ok ? `${info.kind} · ${formatFileSize(info.size)}` : ""}</span><span>{info?.ok ? new Date(info.modified).toLocaleString() : ""}</span><span className="fp-preview-path">{path}</span></div><div className="fp-preview-actions"><button onClick={() => openFileInView(path)}>Open</button><button onClick={() => showFileOnCanvasFromAnywhere(path)}>Show on canvas</button><button onClick={() => void window.feynest.fs.reveal(path)}>Reveal in Finder</button><button onClick={() => void navigator.clipboard.writeText(path)}>Copy path</button></div></aside>;
}
