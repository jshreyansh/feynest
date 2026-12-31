import { cloneElement, Fragment, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { allocateWorktreePort, scriptSupportsPreviewPort } from "../../shared/folder-config";
import { openWorktreePreviewBrowser, resolveDefaultAgentLaunch, runFolderScript } from "../actions/folderLifecycle";
import { openFolderTool, parseFolderToolId, type FolderToolKind } from "../actions/folderTools";
import { openListedLiveChat } from "../actions/openSession";
import { PickerPopover } from "../agents/AgentPicker";
import type { CanvasTerminalItem } from "../components/sessionPanelModel";
import { useT } from "../i18n/useT";
import { PebbleIcon, type PebbleName } from "../icons/pebbles/PebbleIcon";
import { useArtifactCount } from "../stores/artifactsStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import type { ProjectData, WorktreeData } from "../types";
import { diffTotals, type DiffTotals } from "./chat/chatPlaceModel";
import { TerminalRow, terminalMark } from "./chatRows";
import { dockEntry, startWorker } from "./dockEntries";
import { FolderAddMenu } from "./FolderAddMenu";
import { Chevron, DiffCount, NavGroup, NavRow, PinGlyph, PlusGlyph, RowAction, StatusMark, WorktreeGlyph } from "./NavParts";
import { folderPlaceCount, foldedMarks, type NavList, type RowMark } from "./navListModel";
import { foldedFolderLiveCount, partitionQuietWorktrees } from "./worktreeQuietModel";

/**
 * One folder of the index panel: its name, its places (Files, Changes,
 * Artifacts, More), then what's in it: Chats with the archived ones inside,
 * Terminals, Worktrees. Every list folds, and a folded one still shows what
 * needs you, what's running and what's new.
 */
export function NavFolder({
  name,
  path,
  project,
  git,
  pinned,
  open,
  onToggle,
  isListOpen,
  onToggleList,
  chats,
  chatMarks,
  archived,
  archivedCount,
  terminals,
  terminalNames,
  selectedTerminal,
  actionsOpen,
  onActions,
  onWorktreeMenu,
}: {
  name: string;
  path: string;
  /** Null for a folder that's only in past sessions. */
  project: ProjectData | null;
  git: boolean;
  pinned: boolean;
  open: boolean;
  onToggle: () => void;
  isListOpen: (list: NavList) => boolean;
  onToggleList: (list: NavList) => void;
  chats: ReactNode;
  chatMarks: readonly (RowMark | null)[];
  /** The archived rows; built only while they're shown. */
  archived: () => ReactNode;
  archivedCount: number;
  terminals: readonly CanvasTerminalItem[];
  terminalNames: ReadonlyMap<string, string>;
  selectedTerminal: string | null;
  actionsOpen: boolean;
  onActions: (open: boolean) => void;
  onWorktreeMenu: (at: { x: number; y: number }, worktree: WorktreeData) => void;
}) {
  const t = useT();
  const primary = project?.worktrees.find((w) => w.isPrimary) ?? project?.worktrees[0];
  const others = useMemo(() => project?.worktrees.filter((w) => !w.isPrimary) ?? [], [project]);
  const count = foldedFolderLiveCount(open, chatMarks.length);
  const mark = open ? null : foldedMarks(chatMarks)[0];
  return (
    <section aria-label={name} className="tc-nl mt-0.5">
      <div className="relative">
        <button
          type="button"
          className={`tc-sq-ctl flex h-8 w-full items-center gap-2 px-2 text-left hover:bg-[var(--fill-hover)] ${project ? "pr-8" : ""}`}
          aria-expanded={open}
          title={path}
          onClick={onToggle}
        >
          <Chevron open={open} />
          <FolderGlyph git={git} label={git ? t.nav_git_folder : undefined} />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--text-primary)]">{name}</span>
          {pinned && <span className="shrink-0 text-[var(--text-muted)]"><PinGlyph size={10} /></span>}
          {open && git && primary?.name && <span className="tc-mono max-w-[36%] shrink truncate text-[11px] text-[var(--text-muted)]">{primary.name}</span>}
          {count !== null && (
            <span className="inline-flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-[var(--text-muted)]">
              {mark && <StatusMark mark={mark} />}
              {t.chat_list_results(count)}
            </span>
          )}
        </button>
        {/* Start something in this folder: a chat, a terminal, a worktree. */}
        {project && <FolderAddMenu project={project} git={git} />}
      </div>
      {open && (
        <div className="tc-nl-folder">
          {project && <FolderPlaces project={project} git={git} actionsOpen={actionsOpen} onActions={onActions} />}
          {chatMarks.length > 0 && (
            <NavGroup label={t.nav_chats} count={chatMarks.length} marks={chatMarks} open={isListOpen("chats")} onToggle={() => onToggleList("chats")}>
              {chats}
            </NavGroup>
          )}
          {archivedCount > 0 && (
            <NavGroup label={t.nav_archived} count={archivedCount} open={isListOpen("archived")} onToggle={() => onToggleList("archived")}>
              {isListOpen("archived") && archived()}
            </NavGroup>
          )}
          {terminals.length > 0 && (
            <NavGroup label={t.nav_terminals} count={terminals.length} marks={terminals.map(terminalMark)} open={isListOpen("terminals")} onToggle={() => onToggleList("terminals")}>
              {terminals.map((item) => (
                <TerminalRow
                  key={item.terminalId}
                  item={item}
                  name={terminalNames.get(item.terminalId) ?? item.title}
                  selected={selectedTerminal === item.terminalId}
                  onClick={() => openListedLiveChat(item.terminalId)}
                />
              ))}
            </NavGroup>
          )}
          {project && git && others.length > 0 && (
            <NavGroup label={t.nav_worktrees} count={others.length} open={isListOpen("worktrees")} onToggle={() => onToggleList("worktrees")}>
              {isListOpen("worktrees") && <Worktrees project={project} worktrees={others} onOpenMenu={onWorktreeMenu} />}
            </NavGroup>
          )}
        </div>
      )}
    </section>
  );
}

/** A folder; one git tracks wears </> inside it. */
export function FolderGlyph({ git, label }: { git: boolean; label?: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" className="shrink-0 text-[var(--text-muted)]" role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z" />
      {git && <path d="M6.6 7.4L5.2 8.8l1.4 1.4M9.4 7.4l1.4 1.4-1.4 1.4" strokeWidth="1.3" />}
    </svg>
  );
}

const PLACE_ICON = 18;

function MoreGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="12.5" cy="8" r="1.4" />
    </svg>
  );
}

/** Which folder tool is in front, on the canvas or in the grid. */
function useOpenFolderTool() {
  const onCanvas = useCanvasPageStore((s) => (s.page === "tool" ? s.toolId : null));
  const mode = useWorkdeskViewStore((s) => s.mode);
  const node = useWorkdeskViewStore((s) => s.openNode);
  const id = mode === "grid" ? (node?.kind === "tool" ? node.id : null) : onCanvas;
  return id ? parseFolderToolId(id) : null;
}

/** A folder's places promote in priority order as the strip gains room. */
function FolderPlaces({ project, git, actionsOpen, onActions }: { project: ProjectData; git: boolean; actionsOpen: boolean; onActions: (open: boolean) => void }) {
  const t = useT();
  const primary = project.worktrees.find((w) => w.isPrimary) ?? project.worktrees[0];
  const path = primary?.path ?? null;
  const totals = useDiffTotals(useMemo(() => (git && path ? [path] : []), [git, path]));
  const tool = useOpenFolderTool();
  const isOpen = (kind: FolderToolKind) => !!path && tool?.kind === kind && tool.path === path;
  const config = useFolderConfigStore((s) => s.getCached(project.path));
  const openSettings = useFolderConfigStore((s) => s.openModal);
  const scripts = (config?.scripts ?? []).filter((s) => !s.runOnWorktreeArchive);
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const artifacts = useArtifactCount(workdeskId, path);
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(3);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false);
  const change = path ? totals.get(path) : undefined;
  const settings = (tab: "defaults" | "scripts") => openSettings({ folderPath: project.path, projectName: project.name, isGit: git, tab });

  const place = (kind: FolderToolKind, label: string, icon: PebbleName, enabled: boolean, notify: number, value: ReactNode, said = label) => (
    <button
      type="button"
      data-nav-pick=""
      disabled={!enabled}
      title={t.nav_strip_pane(said)}
      aria-pressed={isOpen(kind)}
      data-on={isOpen(kind) ? "" : undefined}
      className="tc-nl-tool"
      onClick={() => path && openFolderTool({ kind, path })}
    >
      <span className="tc-nl-tool-top"><PebbleIcon name={icon} size={PLACE_ICON} notify={notify} />{value}</span>
      <span>{label}</span>
    </button>
  );
  const inMenu = (kind: FolderToolKind, label: string, icon: PebbleName, enabled: boolean) => (
    <MenuRow icon={icon} label={label} disabled={!enabled} goes on={isOpen(kind)} onPick={() => {
      setMore(false);
      if (path) openFolderTool({ kind, path });
    }} />
  );

  const places: {
    key: string;
    active: boolean;
    renderTile: () => ReactElement<{ className?: string; tabIndex?: number }>;
    renderMenu: () => ReactNode;
  }[] = [
    {
      key: "files",
      active: isOpen("files"),
      renderTile: () => place("files", t.nav_files, "files", !!path, 0, null),
      renderMenu: () => inMenu("files", t.nav_files, "files", !!path),
    },
    ...(git
      ? [{
          key: "changes",
          active: isOpen("changes"),
          renderTile: () => place("changes", t.nav_changes, "changes", !!path, change?.additions ?? 0, <DiffCount totals={change} />, change ? `${t.nav_changes} +${change.additions} −${change.deletions}` : undefined),
          renderMenu: () => inMenu("changes", t.nav_changes, "changes", !!path),
        }]
      : []),
    {
      key: "artifacts",
      active: isOpen("artifacts"),
      renderTile: () => place("artifacts", t.art.navRow, "artifacts", !!path, artifacts, artifacts > 0 ? <span>{artifacts}</span> : null),
      renderMenu: () => inMenu("artifacts", t.art.navRow, "artifacts", !!path),
    },
    {
      key: "memory",
      active: isOpen("memory"),
      renderTile: () => place("memory", t.nav_memory, "memory", !!path, 0, null),
      renderMenu: () => inMenu("memory", t.nav_memory, "memory", !!path),
    },
    ...(git
      ? [{
          key: "history",
          active: isOpen("history"),
          renderTile: () => place("history", t.nav_history, "history", !!path, 0, null),
          renderMenu: () => inMenu("history", t.nav_history, "history", !!path),
        }]
      : []),
    {
      key: "actions",
      active: actionsOpen,
      renderTile: () => (
        <button type="button" className="tc-nl-tool" disabled={!primary} aria-expanded={actionsOpen} data-on={actionsOpen ? "" : undefined} onClick={() => onActions(!actionsOpen)}>
          <span className="tc-nl-tool-top"><PebbleIcon name="actions" size={PLACE_ICON} />{scripts.length > 0 && <span>{scripts.length}</span>}</span>
          <span>{t.nav_strip_actions}</span>
        </button>
      ),
      renderMenu: () => (
        <MenuRow icon="actions" label={t.nav_strip_actions} count={scripts.length} disabled={!primary} on={actionsOpen} onPick={() => {
          setMore(false);
          onActions(!actionsOpen);
        }} />
      ),
    },
    {
      key: "settings",
      active: false,
      renderTile: () => (
        <button type="button" className="tc-nl-tool" disabled={!path} onClick={() => settings("defaults")}>
          <span className="tc-nl-tool-top"><PebbleIcon name="settings" size={PLACE_ICON} /></span>
          <span>{t.nav_strip_folder_settings}</span>
        </button>
      ),
      renderMenu: () => (
        <MenuRow icon="settings" label={t.nav_strip_folder_settings} disabled={!path} onPick={() => {
          setMore(false);
          settings("defaults");
        }} />
      ),
    },
  ];
  // Observe the strip itself: indentation and panel padding are already excluded.
  useEffect(() => {
    const strip = stripRef.current;
    const measure = measureRef.current;
    if (!strip || !measure) return;
    const update = () => {
      const widths = [...measure.children].map((node) => node.getBoundingClientRect().width);
      const width = strip.clientWidth - 12;
      if (width <= 0 || widths.some((w) => w <= 0)) return;
      const count = folderPlaceCount(width, widths.slice(0, -1), widths[widths.length - 1]);
      setVisibleCount(count);
      if (count === places.length) setMore(false);
    };
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    for (const item of measure.children) observer.observe(item);
    update();
    return () => observer.disconnect();
  }, [t, git, places.length, change?.additions, change?.deletions, artifacts, scripts.length]);
  const shownCount = Math.min(visibleCount, places.length);
  const visiblePlaces = places.slice(0, shownCount);
  const hiddenPlaces = places.slice(shownCount);
  const overflow = hiddenPlaces.length > 0;

  return (
    <>
      <div ref={stripRef} className="tc-nl-tools" role="group" data-pb-tips="bottom" aria-label={t.nav_strip_tools}>
        <div ref={measureRef} className="tc-nl-tools-measure" aria-hidden="true" inert>
          {places.map((entry) => <div key={entry.key}>{cloneElement(entry.renderTile(), { className: "tc-nl-tool-measured", tabIndex: -1 })}</div>)}
          <div><span className="tc-nl-tool-measured">{t.nav_strip_more}</span></div>
        </div>
        {visiblePlaces.map((entry) => <div className="tc-nl-tool-slot" key={entry.key}>{entry.renderTile()}</div>)}
        {overflow && <button
          ref={moreRef}
          type="button"
          className="tc-nl-tool"
          aria-haspopup="menu"
          aria-expanded={more}
          data-on={more || hiddenPlaces.some((entry) => entry.active) ? "" : undefined}
          onClick={() => setMore((v) => !v)}
        >
          <span className="tc-nl-tool-top"><MoreGlyph size={PLACE_ICON} /></span>
          <span>{t.nav_strip_more}</span>
        </button>}
      </div>
      {overflow && more && moreRef.current && (
        <PickerPopover anchor={moreRef.current} label={t.nav_strip_more} width={206} align="right" role="menu" onClose={(refocus) => {
          setMore(false);
          if (refocus) moreRef.current?.focus();
        }}>
          {hiddenPlaces.map((entry) => <Fragment key={entry.key}>{entry.renderMenu()}</Fragment>)}
        </PickerPopover>
      )}
      {actionsOpen && primary && (
        <NavGroup label={t.nav_strip_actions} count={scripts.length} open onToggle={() => onActions(false)}>
          {scripts.map((script) => (
            <NavRow
              key={script.id}
              pick={false}
              icon={<PlayGlyph />}
              name={script.name}
              title={script.command}
              right={<span className="tc-nl-diff max-w-[110px] text-ellipsis">{script.command}</span>}
              actions={scriptSupportsPreviewPort(script) ? (
                <RowAction icon label={t.nav_action_preview(script.name)} onClick={() => openWorktreePreviewBrowser({ project, worktree: primary, urlTemplate: script.openBrowserUrl })}>
                  <GlobeGlyph />
                </RowAction>
              ) : undefined}
              onClick={() => void runFolderScript({ project, worktree: primary, script })}
            />
          ))}
          <NavRow pick={false} dim icon={<PlusGlyph />} name={t.nav_strip_configure_actions} onClick={() => settings("scripts")} />
        </NavGroup>
      )}
    </>
  );
}

function MenuRow({ icon, label, count, disabled = false, goes = false, on = false, onPick }: { icon: PebbleName; label: string; count?: number; disabled?: boolean; /** Takes you somewhere, so the panel closes when it's over the rest. */ goes?: boolean; on?: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitem" data-pick="" data-nav-pick={goes ? "" : undefined} aria-disabled={disabled || undefined} data-on={on ? "" : undefined} className="tc-nl-foot" onClick={() => !disabled && onPick()}>
      <PebbleIcon name={icon} size={16} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="tc-nl-count">{count}</span> : null}
    </button>
  );
}

function PlayGlyph() {
  return <svg width="9" height="9" viewBox="0 0 10 10" fill="currentColor" aria-hidden="true"><path d="M2 1.2v7.6L8.6 5z" /></svg>;
}

function GlobeGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.8 1.6 1.8 9.4 0 11M8 2.5c-1.8 1.6-1.8 9.4 0 11" />
    </svg>
  );
}

/** A git folder's other worktrees, the ones in use first: click for what changed, + to start a chat, ⋯ or right-click for the rest. */
function Worktrees({ project, worktrees, onOpenMenu }: { project: ProjectData; worktrees: readonly WorktreeData[]; onOpenMenu: (at: { x: number; y: number }, worktree: WorktreeData) => void }) {
  const t = useT();
  const config = useFolderConfigStore((s) => s.getCached(project.path));
  const tool = useOpenFolderTool();
  const totals = useDiffTotals(useMemo(() => worktrees.map((w) => w.path), [worktrees]));
  const ordered = useMemo(() => {
    const { active, idle } = partitionQuietWorktrees(worktrees, new Set(totals.keys()));
    return [...active, ...idle];
  }, [worktrees, totals]);
  const start = (w: WorktreeData) => {
    const agent = resolveDefaultAgentLaunch(config?.defaultAgent ?? null);
    const where = { projectId: project.id, worktreeId: w.id, label: `${project.name} · ${w.name}` };
    if (agent) startWorker(agent.entry, where, agent.profile, agent.customAgent);
    else startWorker(dockEntry("claude"), where);
  };
  return (
    <>
      {ordered.map((w) => (
        <NavRow
          key={w.id}
          icon={<WorktreeGlyph />}
          name={w.name}
          title={[`${w.path} (FEYNEST_PORT=${allocateWorktreePort(project.path, w.path, false)})`, w.terminals.length > 0 ? t.nav_worktree_open(w.terminals.length) : ""].filter(Boolean).join(" · ")}
          right={<DiffCount totals={totals.get(w.path)} />}
          selected={tool?.kind === "changes" && tool.path === w.path}
          onClick={() => openFolderTool({ kind: "changes", path: w.path })}
          onContextMenu={(e) => {
            e.preventDefault();
            onOpenMenu({ x: e.clientX, y: e.clientY }, w);
          }}
          actions={
            <>
              <RowAction icon label={t.nav_worktree_start(w.name)} onClick={() => start(w)}><PlusGlyph size={11} /></RowAction>
              <RowAction icon label={t.nav_worktree_more(w.name)} onClick={(e) => {
                const at = e.currentTarget.getBoundingClientRect();
                onOpenMenu({ x: at.left, y: at.bottom + 4 }, w);
              }}><MoreGlyph size={12} /></RowAction>
            </>
          }
        />
      ))}
    </>
  );
}

/** What each of these checkouts has changed, read while something shows it, and again a moment after a file moves. Only ones with changes are in it. */
function useDiffTotals(paths: readonly string[]): ReadonlyMap<string, DiffTotals> {
  const [totals, setTotals] = useState<ReadonlyMap<string, DiffTotals>>(() => new Map());
  const key = paths.join("\n");
  useEffect(() => {
    const read = window.feynest?.project?.diff;
    const list = key ? key.split("\n") : [];
    if (!read || list.length === 0) {
      setTotals(new Map());
      return;
    }
    let live = true;
    const readAll = () =>
      void Promise.all(
        list.map(async (path) => {
          try {
            const { files } = await read(path);
            return files.length > 0 ? ([path, diffTotals(files)] as const) : null;
          } catch {
            // A checkout that can't be read shows no numbers.
            return null;
          }
        }),
      ).then((all) => {
        if (live) setTotals(new Map(all.filter((x) => x !== null)));
      });
    readAll();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.feynest.fs?.onDirChanged?.((changed) => {
      if (!list.some((path) => changed.startsWith(path))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(readAll, 800);
    });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      off?.();
    };
  }, [key]);
  return totals;
}
