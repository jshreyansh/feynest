import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, FolderOpen, History, MoreHorizontal, RotateCcw, X } from "lucide-react";
import { exportOptionsFor, type ArtifactExportOption } from "../../shared/artifact-export";
import { internetAllowed, type ArtifactSummary, type ArtifactVersion } from "../../shared/artifacts";
import type { BoardCommentHandoff } from "../../shared/board";
import { formatFileSize } from "../../shared/file-tiles";
import { openListedLiveChat } from "../actions/openSession";
import { findTerminal } from "../actions/terminalLookup";
import { PaneAsideButton, PaneFrame } from "../components/PaneFrame";
import { confirmAsync } from "../components/ui/confirmAsync";
import { getDismissStackDepth, useDismissLayer } from "../components/ui/dismissStack";
import { useT } from "../i18n/useT";
import { useArtifactAt, useArtifactsStore } from "../stores/artifactsStore";
import { getWorkspaceManagerTerminalId, useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useChatDockStore } from "../stores/chatDockStore";
import { useChatDraftStore } from "../stores/chatDraftStore";
import { useNotificationStore } from "../stores/notificationStore";
import { usePaneStore } from "../stores/paneStore";
import { ArtifactFrame, ArtifactGlyph, SandboxPill, agoWords, editorName } from "./ArtifactFrame";
import { revealArtifact, showArtifactOnCanvas } from "./artifactActions";
import "./artifacts.css";

/**
 * An artifact, full size (piece 8): its page, its versions on the left to
 * step through and restore, Save version, and the per-artifact Allow
 * internet switch. In the pane on the canvas, or a tab in the grid.
 */
export function ArtifactFullView({ path, onClose, embedded }: { path: string; onClose: () => void; embedded: boolean }) {
  const t = useT();
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const { artifact, stamp, settled } = useArtifactAt(workdeskId, path);
  const title = artifact?.manifest.title ?? path.split("/").slice(-2, -1)[0] ?? path;

  useEffect(() => {
    if (embedded) return;
    const onKey = (e: KeyboardEvent) => {
      // An open menu or dialog takes Escape first.
      if (e.key !== "Escape" || getDismissStackDepth() > 0) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [embedded, onClose]);

  const body = artifact ? (
    <Loaded key={artifact.key} artifact={artifact} stamp={stamp} onClose={onClose} embedded={embedded} />
  ) : (
    <div className="art-full flex min-h-0 flex-1 flex-col">
      <div className="art-fbar">
        <span className="art-mark"><ArtifactGlyph /></span>
        <span className="art-name">{title}</span>
        <span className="flex-1" />
        <button type="button" className="art-ib" onClick={onClose} title={t.art.close}><X size={12} /></button>
      </div>
      <div className="art-empty flex-1">
        {settled ? (
          <>
            <b>{t.art.missing}</b>
            <span>{t.art.missingHint}</span>
          </>
        ) : (
          t.loading
        )}
      </div>
    </div>
  );
  if (embedded) return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{body}</div>;
  return (
    <PaneFrame label={title} title={title} glowKey={path} wide>
      {body}
    </PaneFrame>
  );
}

/** What went wrong in main, without Electron's wrapping around it. */
function reasonOf(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.replace(/^Error invoking remote method '[^']*':\s*/, "").replace(/^(?:\w*Error:\s*)+/, "").trim();
}

/**
 * How much the bar has room for: 0 all of it; 1 the lesser actions go in More;
 * 2 the versions go in a drawer; 3 marks lose their words; 4 only the essentials.
 */
const FITS = [920, 760, 680, 480] as const;
type Fit = 0 | 1 | 2 | 3 | 4;

/** Follows the pane's own width, not the window's: a chat may be beside it. */
function useFit(ref: RefObject<HTMLElement | null>): Fit {
  const [fit, setFit] = useState<Fit>(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      // Not laid out (a hidden tab): keep what it had.
      if (el.clientWidth > 0) setFit(FITS.filter((w) => el.clientWidth < w).length as Fit);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return fit;
}

/** A menu under one of the bar's buttons, over the pane and its preview. */
function useBarMenu() {
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = place !== null;

  const show = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) setPlace({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  };
  const close = (refocus: boolean) => {
    setPlace(null);
    if (refocus) buttonRef.current?.focus();
  };
  useDismissLayer({ open, onDismiss: () => close(true), containerRef: menuRef, triggerRef: buttonRef, dismissOnOutsideClick: true });

  const items = () => [...(menuRef.current?.querySelectorAll<HTMLButtonElement>("[role^=menuitem]:not(:disabled)") ?? [])];
  useEffect(() => {
    if (!open) return;
    items()[0]?.focus();
    // A click in the preview goes to its own page: this window only loses focus.
    const away = () => setPlace(null);
    window.addEventListener("blur", away);
    window.addEventListener("resize", away);
    return () => {
      window.removeEventListener("blur", away);
      window.removeEventListener("resize", away);
    };
  }, [open]);

  const onMenuKey = (e: ReactKeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown") all[(at + 1) % all.length]?.focus();
    else if (e.key === "ArrowUp") all[(at - 1 + all.length) % all.length]?.focus();
    else if (e.key === "Home") all[0]?.focus();
    else if (e.key === "End") all[all.length - 1]?.focus();
    else if (e.key === "Tab") close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const button = {
    ref: buttonRef,
    "aria-haspopup": "menu" as const,
    "aria-expanded": open,
    onClick: () => (open ? close(false) : show()),
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (e.key !== "ArrowDown" || open) return;
      e.preventDefault();
      show();
    },
  };
  const menu = (label: string, children: ReactNode) =>
    place &&
    createPortal(
      <div ref={menuRef} role="menu" aria-label={label} className="art-export-menu" style={place} onKeyDown={onMenuKey}>
        {children}
      </div>,
      document.body,
    );
  return { button, menu, close };
}

/** Export, in the formats that suit this kind of artifact. */
function ExportMenu({ artifact }: { artifact: ArtifactSummary }) {
  const w = useT().art;
  const notify = useNotificationStore((s) => s.notify);
  const [exporting, setExporting] = useState(false);
  const { button, menu, close } = useBarMenu();
  const options = exportOptionsFor(artifact.manifest.kind, artifact.manifest.entry);

  const run = async (opt: ArtifactExportOption) => {
    close(true);
    setExporting(true);
    try {
      const done = await window.feynest.artifacts.export(artifact.key, opt.format);
      if (done.canceled) return;
      const name = done.outputPath?.split(/[\\/]/).filter(Boolean).pop() ?? w.exportText(opt.label);
      const detail = [
        done.fileCount && done.fileCount > 1 ? w.files(done.fileCount) : "",
        done.bytes ? formatFileSize(done.bytes) : "",
      ].filter(Boolean).join(" · ");
      notify("info", w.exported(name, detail || undefined));
    } catch (err) {
      notify("error", w.exportFailed(reasonOf(err)));
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <button {...button} type="button" className="art-ib" data-artifact-export="" disabled={exporting} title={w.exportHint}>
        {exporting ? w.exporting : w.export}
        <ChevronDown size={12} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {menu(
        w.export,
        options.map((opt) => (
          <button key={opt.format} type="button" role="menuitem" tabIndex={-1} data-artifact-export-format={opt.format} onClick={() => void run(opt)}>
            <span>{w.exportText(opt.label)}</span>
            {opt.hint && <small>{w.exportText(opt.hint)}</small>}
          </button>
        )),
      )}
    </>
  );
}

interface BarAction {
  label: string;
  hint?: string;
  disabled?: boolean;
  /** For one that's on or off. */
  checked?: boolean;
  run: () => void;
}

/** What the bar has no room for. */
function MoreMenu({ actions }: { actions: BarAction[] }) {
  const w = useT().art;
  const { button, menu, close } = useBarMenu();
  return (
    <>
      <button {...button} type="button" className="art-ib" data-artifact-bar-more="" title={w.more} aria-label={w.more}>
        <MoreHorizontal size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>
      {menu(
        w.more,
        actions.map((a) => (
          <button
            key={a.label}
            type="button"
            role={a.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={a.checked}
            tabIndex={-1}
            disabled={a.disabled}
            onClick={() => {
              close(true);
              a.run();
            }}
          >
            <span className="art-menu-line">
              {a.label}
              {a.checked !== undefined && <span className="art-tog" data-on={a.checked || undefined} aria-hidden="true" />}
            </span>
            {a.hint && <small>{a.hint}</small>}
          </button>
        )),
      )}
    </>
  );
}

/** Shown until the newest version passes its check. A click runs it; nothing waits for it. */
function DraftChip({ artifact }: { artifact: ArtifactSummary }) {
  const w = useT().art;
  const notify = useNotificationStore((s) => s.notify);
  const [checking, setChecking] = useState(false);
  const { version, checkedVersion } = artifact.manifest;
  if (version <= 0 || checkedVersion === version) return null;
  const check = async () => {
    setChecking(true);
    try {
      const report = await window.feynest.artifacts.check(artifact.key);
      if (report.pass) notify("info", w.checkPassed(report.p1.length));
      else notify("warn", w.checkFoundIssues(report.p0.length, report.p1.length));
      await useArtifactsStore.getState().refresh(artifact.key);
    } catch (err) {
      notify("error", w.checkFailed(reasonOf(err)));
    } finally {
      setChecking(false);
    }
  };
  return (
    <button type="button" className="art-draft" disabled={checking} title={w.draftHint} onClick={() => void check()} data-artifact-draft="">
      {checking ? w.checking : w.draft}
    </button>
  );
}

function Loaded({ artifact, stamp, onClose, embedded }: { artifact: ArtifactSummary; stamp: number; onClose: () => void; embedded: boolean }) {
  const t = useT();
  const w = t.art;
  const notify = useNotificationStore((s) => s.notify);
  const [versions, setVersions] = useState<ArtifactVersion[] | null>(null);
  const [viewing, setViewing] = useState<number | null>(null);
  const [busy, setBusy] = useState<"save" | "restore" | "net" | null>(null);
  const m = artifact.manifest;
  const online = internetAllowed(m);
  const now = Date.now();
  const root = useRef<HTMLDivElement>(null);
  const fit = useFit(root);
  const folded = fit >= 1;
  const narrow = fit >= 2;
  const tight = fit >= 3;
  const [drawer, setDrawer] = useState(false);
  const drawerOpen = narrow && drawer;
  const drawerId = useId();
  const drawerRef = useRef<HTMLElement>(null);
  const drawerButton = useRef<HTMLButtonElement>(null);
  useDismissLayer({
    open: drawerOpen,
    onDismiss: () => {
      setDrawer(false);
      drawerButton.current?.focus();
    },
    containerRef: drawerRef,
    triggerRef: drawerButton,
    dismissOnOutsideClick: true,
  });
  useEffect(() => {
    if (!narrow) setDrawer(false);
  }, [narrow]);
  useEffect(() => {
    if (!drawerOpen) return;
    // A click in the preview goes to its own page: this window only loses focus.
    const away = () => setDrawer(false);
    window.addEventListener("blur", away);
    return () => window.removeEventListener("blur", away);
  }, [drawerOpen]);
  const view = (n: number | null) => {
    setViewing(n);
    setDrawer(false);
  };

  useEffect(() => {
    let live = true;
    void window.feynest?.artifacts.versions(artifact.key).then((v) => live && setVersions(v)).catch(() => live && setVersions([]));
    return () => { live = false; };
  }, [artifact.key, stamp]);

  const refresh = () => useArtifactsStore.getState().refresh(artifact.key);
  const save = async () => {
    setBusy("save");
    try {
      const v = await window.feynest.artifacts.saveVersion(artifact.key);
      notify("info", w.saved(v.n));
      setViewing(null);
      await refresh();
    } catch {
      notify("error", w.failed);
    } finally {
      setBusy(null);
    }
  };
  const restore = async (n: number) => {
    const ok = await confirmAsync({ title: w.restoreTitle(n), body: w.restoreBody, confirmLabel: w.restore });
    if (!ok) return;
    setBusy("restore");
    try {
      const v = await window.feynest.artifacts.restore(artifact.key, n);
      notify("info", w.restored(n, v.n));
      setViewing(null);
      await refresh();
    } catch {
      notify("error", w.failed);
    } finally {
      setBusy(null);
    }
  };
  const toggleNet = async () => {
    setBusy("net");
    try {
      await window.feynest.artifacts.setAllowInternet(artifact.key, !online);
      await refresh();
    } catch {
      notify("error", w.failed);
    } finally {
      setBusy(null);
    }
  };
  /** A comment pinned on a Design Board goes to the agent who built it (if still open), otherwise the workdesk manager. */
  const boardComment = async (c: BoardCommentHandoff) => {
    const note = w.boardNote({
      title: m.title,
      dir: artifact.dir,
      version: viewing ?? undefined,
      artboard: c.artboardTitle,
      file: c.artboardFile,
      x: c.xPct,
      y: c.yPct,
      tweaks: c.tweaks && Object.entries(c.tweaks).map(([name, value]) => `${name}: ${value}`).join("; "),
      comment: c.comment,
    });
    const authorTerminalId =
      (m.updatedBy?.agent !== "person" ? m.updatedBy?.terminal : undefined) ??
      (m.createdBy?.agent !== "person" ? m.createdBy?.terminal : undefined);
    const managerTerminalId = getWorkspaceManagerTerminalId();
    const creatorLive = authorTerminalId && authorTerminalId !== managerTerminalId ? findTerminal(authorTerminalId) : null;
    try {
      if (creatorLive) {
        useChatDraftStore
          .getState()
          .setText(creatorLive.terminal.id, (prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${note}` : note));
        openListedLiveChat(creatorLive.terminal.id);
      } else {
        const dock = useChatDockStore.getState();
        // One the chat hasn't taken yet (no manager so far) stays, with this after it.
        dock.insertIntoDraft(dock.draftInsert ? `${dock.draftInsert}\n\n${note}` : note);
      }
    } catch {
      try {
        await navigator.clipboard.writeText(note);
        notify("warn", w.boardCommentCopied);
      } catch {
        notify("error", w.failed);
      }
      return;
    }
    notify("info", w.boardCommentSent);
    // A copy is a convenience. It's refused while the board's own page has the focus, and nothing is lost.
    await navigator.clipboard?.writeText(note).catch(() => {});
  };
  const imported = m.origin === "imported";
  const newest = versions && versions.length ? versions[versions.length - 1].n : m.version;

  return (
    <div ref={root} className="art-full flex min-h-0 flex-1 flex-col" data-artifact-full={artifact.key}>
      <div className="art-fbar" data-panel-bar="">
        {fit < 4 && <span className="art-mark"><ArtifactGlyph /></span>}
        <span className="art-name" title={`${m.title}\n${artifact.dir}`}>{m.title}</span>
        {!narrow && <span className="art-badge">{w.kindBadge(m.kind)}</span>}
        {!narrow && <span className="art-meta">{formatFileSize(m.size)} · {w.versionN(m.version)}</span>}
        {artifact.unsaved && (tight ? <i className="art-unsaved" role="img" aria-label={w.unsaved} title={`${w.unsaved}. ${w.unsavedHint}`} /> : <span className="art-unsaved-pill" title={w.unsavedHint}>{w.unsaved}</span>)}
        <DraftChip artifact={artifact} />
        <span className="flex-1" />
        {narrow && (
          <button
            ref={drawerButton}
            type="button"
            className="art-ib"
            data-artifact-versions=""
            aria-expanded={drawerOpen}
            aria-controls={drawerId}
            aria-label={w.versions}
            title={w.versions}
            onClick={() => setDrawer(!drawer)}
          >
            <History size={13} strokeWidth={1.75} aria-hidden="true" />
            {!tight && w.versions}
          </button>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={online}
          className="art-ib"
          data-artifact-internet=""
          hidden={folded}
          disabled={busy !== null || imported}
          title={imported ? w.internetImported : w.allowInternetHint}
          onClick={() => void toggleNet()}
        >
          {w.allowInternet}
          <span className="art-tog" data-on={online || undefined} aria-hidden="true" />
        </button>
        <button type="button" className="art-ib" data-tone="primary" hidden={fit >= 4} disabled={busy !== null} onClick={() => void save()} data-artifact-save="">
          {busy === "save" ? w.saving : w.saveVersion}
        </button>
        <ExportMenu artifact={artifact} />
        <button type="button" className="art-ib" hidden={folded} data-grid-back-canvas={embedded ? "" : undefined} onClick={() => showArtifactOnCanvas(artifact)} title={t.file_tile_show_on_canvas_hint}>
          {t.file_tile_canvas}
        </button>
        <button type="button" className="art-ib" hidden={folded} onClick={() => revealArtifact(artifact)} title={w.reveal} aria-label={w.reveal}>
          <FolderOpen size={13} aria-hidden="true" />
        </button>
        {folded && (
          <MoreMenu
            actions={[
              ...(fit >= 4 ? [{ label: busy === "save" ? w.saving : w.saveVersion, disabled: busy !== null, run: () => void save() }] : []),
              { label: w.allowInternet, hint: imported ? w.internetImported : w.allowInternetHint, checked: online, disabled: busy !== null || imported, run: () => void toggleNet() },
              { label: t.file_tile_canvas, run: () => showArtifactOnCanvas(artifact) },
              { label: w.reveal, run: () => revealArtifact(artifact) },
              ...(tight && !embedded ? [{ label: t.pane_aside_hint, run: () => usePaneStore.getState().setAside(true) }] : []),
            ]}
          />
        )}
        {!embedded && !tight && <PaneAsideButton />}
        <button type="button" className="art-ib" onClick={onClose} title={w.close} aria-label={w.close}><X size={12} /></button>
      </div>
      <div className="art-fbody" data-narrow={narrow || undefined}>
        <aside ref={drawerRef} id={drawerId} className="art-vlist" aria-label={w.versions} hidden={narrow && !drawerOpen}>
          <div className="art-cap">{w.versions}</div>
          <button type="button" className="art-vrow" aria-current={viewing === null || undefined} onClick={() => view(null)}>
            <span className="t">{w.live}{artifact.unsaved ? " ·" : ""} {artifact.unsaved && <i className="art-unsaved" />}</span>
            <span className="d">{artifact.unsaved ? w.unsavedHint : w.liveHint}</span>
          </button>
          {(versions ?? []).slice().reverse().map((v) => {
            const by = v.by ? (v.by.agent === "person" ? w.person : v.by.name || v.by.agent) : undefined;
            return (
              <div key={v.n} className="art-vrow-wrap" aria-current={viewing === v.n || undefined}>
                <button type="button" className="art-vrow" aria-current={viewing === v.n || undefined} onClick={() => view(v.n)} data-artifact-version={v.n}>
                  <span className="t">
                    {w.versionN(v.n)} · {v.n === newest && v.at > now - 60_000 ? w.now : agoWords(v.at, now, w.ago)}
                  </span>
                  <span className="d">{[by, v.note].filter(Boolean).join(": ") || `${w.files(v.files)} · ${formatFileSize(v.size)}`}</span>
                </button>
                {v.n !== newest || artifact.unsaved ? (
                  <button type="button" className="art-restore" disabled={busy !== null} onClick={() => void restore(v.n)} title={w.restore} data-artifact-restore={v.n}>
                    <RotateCcw size={11} aria-hidden="true" />
                    {w.restore}
                  </button>
                ) : null}
              </div>
            );
          })}
          <p className="art-vhint">{editorName(artifact, w.person) ? w.edited(agoWords(artifact.modified, now, w.ago), editorName(artifact, w.person)) : ""}</p>
        </aside>
        <div className="art-fpreview">
          {viewing !== null && (
            <div className="art-viewing">
              {w.viewing(viewing)}
              <button type="button" onClick={() => setViewing(null)}>{w.backToLive}</button>
            </div>
          )}
          <ArtifactFrame key={viewing ?? "live"} artifact={artifact} stamp={stamp} version={viewing ?? undefined} workdeskId={useCanvasRegistryStore.getState().activeCanvasId} onBoardHandoff={(c) => void boardComment(c)} />
          <SandboxPill online={online} />
        </div>
      </div>
    </div>
  );
}
