import { PanelMinimise } from "../workdesk/panels/PanelMinimise";
import { PebbleIcon, finderIconName } from "../icons/pebbles/PebbleIcon";
import { useProjectStore } from "../stores/projectStore";
import { Minimize2, X } from "lucide-react";
import { CodeEditor, guessLanguage, type CodeEditorHandle } from "../files/codeEditorLazy";
import { AudioPreview, CantPreview, HoverVideo, PdfPreview } from "../files/FilePreview";
import { showFileOnCanvasFromAnywhere } from "../files/fileTileActions";
import { fileTileKindByName, type FileTileInfo } from "../../shared/file-tiles";
import {
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useCanvasStore } from "../stores/canvasStore";
import { useCanvasPageStore } from "../stores/canvasPageStore";
import { useFileRevealStore } from "../stores/fileRevealStore";
import { PaneAsideButton, PaneFrame } from "./PaneFrame";
import { useThemeStore } from "../stores/themeStore";
import { useT } from "../i18n/useT";
import { confirmAsync } from "./ui/confirmAsync";
import { REQUEST_CLOSE_FILE_EDITOR_EVENT, type CloseFileEditorEventDetail } from "../actions/openSession";
import { isArtifactManifestPath } from "../../shared/artifacts";
import { ArtifactFullView } from "../artifacts/ArtifactFullView";

/*
 * Full-canvas file editor drawer.
 *
 * Slides in from the right over the right panel + canvas. Two levels:
 *   level-1 (default): 60% of viewport width — right panel fully
 *                      covered, canvas still half-visible so you can
 *                      see terminals running while reading code.
 *   level-2 (expanded): full area minus the left panel — immersive.
 *
 * The left panel is deliberately NOT covered: project navigation stays
 * reachable so switching files doesn't require closing the drawer.
 */
interface FileReadSuccess {
  content: string;
  type?: "text" | "markdown" | "image" | "binary" | string;
}
interface FileReadError {
  error: string;
  size?: string;
}
type FileReadResult = FileReadSuccess | FileReadError;

function isReadSuccess(r: FileReadResult): r is FileReadSuccess {
  return "content" in r;
}

/**
 * `embedded`: the editor fills a tab of the workdesk view instead of
 * floating over the canvas, for the file the tab holds; closing goes
 * through the tab.
 */
export function FileEditorDrawer({ embedded }: { embedded?: { path: string; onClose: () => void } } = {}) {
  const drawerPath = useCanvasStore((s) => s.fileEditorPath);
  const path = embedded ? embedded.path : drawerPath;
  // An artifact's artifact.json opens as the artifact (src/artifacts/ArtifactFullView.tsx).
  if (path && isArtifactManifestPath(path)) return <ArtifactPane path={path} embedded={embedded} />;
  return <PlainFileEditor embedded={embedded} />;
}

function ArtifactPane({ path, embedded }: { path: string; embedded?: { path: string; onClose: () => void } }) {
  const closeDrawer = useCanvasStore((s) => s.closeFileEditor);
  const page = useCanvasPageStore((s) => s.page);
  // The pane holds one thing: another page opening replaces the artifact.
  useEffect(() => {
    if (page && !embedded) closeDrawer();
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleClose = () => {
    const backTo = !embedded ? useCanvasPageStore.getState().returnToolId : null;
    if (embedded) embedded.onClose();
    else closeDrawer();
    if (backTo) useCanvasPageStore.getState().openTool(backTo);
  };
  return <ArtifactFullView path={path} embedded={!!embedded} onClose={handleClose} />;
}

function formatFileSubpath(
  fullPath: string,
  projects: Array<{ name: string; path: string; worktrees: Array<{ name: string; path: string; isPrimary?: boolean }> }>,
): string {
  const normalized = fullPath.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const parentDir = lastSlash > 0 ? normalized.slice(0, lastSlash) : "";
  if (!parentDir) return "";

  let bestLabel: string | null = null;
  let bestLen = -1;
  for (const project of projects) {
    const candidates: Array<{ root: string; prefix: string }> = [
      { root: project.path.replace(/\\/g, "/").replace(/\/+$/, ""), prefix: project.name },
      ...project.worktrees.map((w) => ({
        root: w.path.replace(/\\/g, "/").replace(/\/+$/, ""),
        prefix: w.isPrimary || !w.name || w.name === project.name ? project.name : `${project.name} · ${w.name}`,
      })),
    ];
    for (const c of candidates) {
      if (!c.root || c.root.length <= bestLen) continue;
      if (parentDir === c.root) {
        bestLen = c.root.length;
        bestLabel = c.prefix;
      } else if (parentDir.startsWith(`${c.root}/`)) {
        bestLen = c.root.length;
        const relDir = parentDir.slice(c.root.length + 1);
        bestLabel = `${c.prefix} / ${relDir}`;
      }
    }
  }
  if (bestLabel) return bestLabel;
  return parentDir.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function PlainFileEditor({ embedded }: { embedded?: { path: string; onClose: () => void } }) {
  const t = useT();
  const drawerPath = useCanvasStore((s) => s.fileEditorPath);
  const path = embedded ? embedded.path : drawerPath;
  const closeDrawer = useCanvasStore((s) => s.closeFileEditor);
  const close = embedded ? embedded.onClose : closeDrawer;
  const projects = useProjectStore((s) => s.projects);
  // The pane holds one thing: All tasks or a finished chat opening replaces the file.
  const page = useCanvasPageStore((s) => s.page);
  const returnToolId = useCanvasPageStore((s) => (!embedded ? s.returnToolId : null));
  const theme = useThemeStore((s) => s.theme);

  const [content, setContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // File type decides what we render in the body: text → CodeMirror 6
  // (editable + savable), image → <img>, binary → placeholder.
  // The IPC returns the label alongside the content.
  const [fileKind, setFileKind] = useState<"text" | "image" | "binary">("text");
  // Video, audio and PDF stream from main, as a file tile's do; and a file
  // with no preview, inside the workdesk's folders, says what it is.
  const [media, setMedia] = useState<FileTileInfo | null>(null);
  const editorRef = useRef<CodeEditorHandle | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  // "Search inside files" opened this file at a line: show it once the text is in.
  const revealFor = useFileRevealStore((s) => (s.pending && s.pending.path === path ? s.pending.line : null));
  useEffect(() => {
    const editor = editorRef.current;
    if (revealFor === null || !path || loading || !editorReady || !editor) return;
    const line = useFileRevealStore.getState().take(path);
    if (line === null) return;
    editor.revealLine(line);
  }, [revealFor, path, loading, editorReady, content]);

  const dirty = content !== originalContent;
  const open = path !== null;


  // Load file when path changes.
  useEffect(() => {
    if (!path || !window.feynest) {
      setContent("");
      setOriginalContent("");
      setLoadError(null);
      return;
    }
    let cancelled = false;
    editorRef.current = null;
    setEditorReady(false);
    setLoading(true);
    setLoadError(null);
    setMedia(null);
    const byName = fileTileKindByName(path);
    if (byName === "video" || byName === "audio" || byName === "pdf") {
      window.feynest.fileTiles
        .inspect(path)
        .then((info) => {
          if (cancelled) return;
          if (info.ok) setMedia(info);
          else setLoadError(info.error === "missing" ? t.file_tile_missing_title : t.file_tile_cant_show(path.split("/").pop() ?? path));
          setContent("");
          setOriginalContent("");
          setFileKind("binary");
          setLoading(false);
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setLoadError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    window.feynest.fs
      .readFile(path)
      .then((result: FileReadResult) => {
        if (cancelled) return;
        if (isReadSuccess(result)) {
          // The backend may also return a success-shaped result with
          // no `content` for binary files (e.g. `{ type: "binary" }`);
          // guard that so we don't crash the reducer with undefined.
          const payload = result.content ?? "";
          setContent(payload);
          setOriginalContent(payload);
          if (result.type === "image") setFileKind("image");
          else if (result.type === "binary") {
            setFileKind("binary");
            void window.feynest.fileTiles.inspect(path).then((info) => {
              if (!cancelled && info.ok) setMedia(info);
            });
          } else setFileKind("text");
        } else {
          setContent("");
          setOriginalContent("");
          setFileKind("text");
          // "too-large" carries a size hint — fold it into the user-
          // visible message so the UI can say "File too large (12 MB)".
          const sizeHint =
            result.error === "too-large" && result.size
              ? ` (${result.size})`
              : "";
          setLoadError((result.error || "read failed") + sizeHint);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setContent("");
        setOriginalContent("");
        setFileKind("text");
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = useCallback(async () => {
    if (!path || !dirty || saving) return;
    setSaving(true);
    try {
      await window.feynest.fs.writeFile(path, content);
      setOriginalContent(content);
    } finally {
      setSaving(false);
    }
  }, [path, content, dirty, saving]);

  const closingRef = useRef<Promise<boolean> | null>(null);
  const handleClose = useCallback((): Promise<boolean> => {
    if (closingRef.current) return closingRef.current;
    const run = (async (): Promise<boolean> => {
      if (dirty) {
        const ok = await confirmAsync({
          title: t.file_editor_discard_confirm,
          body: t.file_editor_discard_body,
          confirmLabel: t.file_editor_discard_action,
          confirmTone: "danger",
          focusCancel: true,
        });
        if (!ok) return false;
      }
      const backTo = !embedded ? useCanvasPageStore.getState().returnToolId : null;
      close();
      if (backTo) useCanvasPageStore.getState().openTool(backTo);
      return true;
    })().finally(() => {
      if (closingRef.current === run) closingRef.current = null;
    });
    closingRef.current = run;
    return run;
  }, [dirty, close, embedded, t]);

  // All tasks or a finished chat opened in the pane: the file gives way
  // (asking first if it has unsaved changes).
  useEffect(() => {
    if (page && !embedded && path) void handleClose();
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

  // Explicit navigation (e.g. Workdesk → Canvas / Tasks / Memory / Grid) requests close
  // through the same dirty-check path so unsaved edits are never silently discarded
  // and concurrent close requests never stack duplicate prompts.
  useEffect(() => {
    if (embedded || !path) return;
    const onRequestClose = (event: Event) => {
      event.preventDefault();
      const custom = event as CustomEvent<CloseFileEditorEventDetail>;
      const promise = handleClose();
      if (custom.detail && typeof custom.detail === "object") {
        custom.detail.handled = promise;
      }
    };
    window.addEventListener(REQUEST_CLOSE_FILE_EDITOR_EVENT, onRequestClose);
    return () => window.removeEventListener(REQUEST_CLOSE_FILE_EDITOR_EVENT, onRequestClose);
  }, [embedded, path, handleClose]);

  // Cmd/Ctrl+S to save, Esc to close — bound at window level while
  // the drawer is open. Capture phase so Monaco's internal shortcut
  // binding doesn't eat Cmd+S first.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSave();
      } else if (e.key === "Escape" && !embedded) {
        // Don't swallow Esc if CodeMirror's find/replace panel has focus.
        const active = document.activeElement;
        if (active instanceof Element && active.closest(".cm-panel")) return;
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, handleSave, handleClose, embedded]);

  if (!open || !path) return null;

  const fileName = path.split("/").pop() ?? path;
  const subPath = formatFileSubpath(path, projects);

  const inner = (
    <>
      {/* Header */}
      <div data-panel-bar="" className="@container shrink-0 flex min-h-[54px] items-center gap-2.5 px-3.5 py-2 border-b border-[var(--divider)] bg-[var(--surface-pane)]">
        {returnToolId && (
          <button
            type="button"
            className="tc-rail-btn flex shrink-0 items-center gap-1 h-7 px-2 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            onClick={() => void handleClose()}
            title={`${t.nav_files} (Esc)`}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10.5 3.5L6 8l4.5 4.5" />
            </svg>
            <span className="@max-[360px]:hidden">{t.nav_files}</span>
          </button>
        )}
        <span
          className="inline-flex h-[32px] w-[32px] shrink-0 items-center justify-center"
          style={{
            borderRadius: 10,
            cornerShape: "squircle",
            background: "color-mix(in srgb, var(--text-primary) 7%, transparent)",
            border: "1px solid var(--divider)",
          } as React.CSSProperties}
          aria-hidden="true"
        >
          <PebbleIcon name={finderIconName(fileName, false)} size={18} still />
        </span>
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="truncate text-[13.5px] font-semibold leading-[20px] tracking-[-0.01em] text-[var(--text-primary)]"
              title={fileName}
            >
              {fileName}
            </span>
            {dirty && (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-warn)]"
                title={t.file_editor_dirty ?? "Unsaved changes"}
              />
            )}
          </div>
          {subPath && (
            <span className="tc-mono truncate text-[11px] leading-[1.3] text-[var(--text-muted)]" title={path}>
              {subPath}
            </span>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          {fileKind === "text" && (dirty || saving) && (
            <button
              type="button"
              className="tc-rail-btn inline-flex h-7 shrink-0 items-center gap-1 border border-[var(--control-border)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] disabled:opacity-50"
              onClick={() => void handleSave()}
              disabled={!dirty || saving}
              title={t.file_editor_save ?? "Save (⌘S)"}
            >
              {saving
                ? (t.file_editor_saving ?? "saving…")
                : (t.file_editor_save ?? "Save")}
            </button>
          )}

          <button
            type="button"
            className="tc-rail-btn inline-flex h-7 shrink-0 items-center justify-center gap-1.5 px-2 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] @max-[440px]:w-7 @max-[440px]:px-0"
            data-grid-back-canvas={embedded ? "" : undefined}
            onClick={() => {
              useCanvasPageStore.getState().clearReturnTool();
              showFileOnCanvasFromAnywhere(path);
            }}
            title={t.file_tile_show_on_canvas_hint}
            aria-label={t.file_tile_show_on_canvas_hint}
          >
            <Minimize2 size={14} strokeWidth={1.7} aria-hidden="true" />
            <span className="@max-[440px]:hidden">{t.file_tile_canvas}</span>
          </button>

          {!embedded && <PaneAsideButton />}
          <PanelMinimise />

          <button
            type="button"
            className="tc-rail-btn inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:text-[var(--red)]"
            onClick={handleClose}
            title={t.file_editor_close ?? "Close (Esc)"}
            aria-label={t.file_editor_close ?? "Close (Esc)"}
          >
            <X size={15} strokeWidth={1.7} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 relative">
        {loading && (
          <div
            className="tc-meta absolute inset-0 flex items-center justify-center"
            role="status"
            aria-live="polite"
          >
            {t.loading}
          </div>
        )}
        {loadError && !loading && (
          <div className="tc-meta absolute inset-0 flex items-center justify-center text-[var(--red)]">
            {loadError}
          </div>
        )}
        {!loadError && !loading && fileKind === "image" && (
          // Image preview — centred, bounded to the drawer's content
          // area so huge screenshots don't blow out the layout. The
          // checkerboard backdrop makes PNG / WebP transparency
          // visible. Zoom level is a fixed fit-to-box; no pan/zoom
          // yet (keep the drawer simple — Monaco is the star).
          <div
            className="absolute inset-0 flex items-center justify-center overflow-auto"
            style={{
              backgroundImage:
                "linear-gradient(45deg, var(--border) 25%, transparent 25%), " +
                "linear-gradient(-45deg, var(--border) 25%, transparent 25%), " +
                "linear-gradient(45deg, transparent 75%, var(--border) 75%), " +
                "linear-gradient(-45deg, transparent 75%, var(--border) 75%)",
              backgroundSize: "16px 16px",
              backgroundPosition: "0 0, 0 8px, 8px -8px, -8px 0",
            }}
          >
            <img
              src={content}
              alt={path.split("/").pop() ?? "image"}
              className="max-w-full max-h-full object-contain"
              style={{ imageRendering: "auto" }}
              draggable={false}
            />
          </div>
        )}
        {!loadError && !loading && media?.ok && media.kind === "video" && (
          <div className="absolute inset-0"><HoverVideo info={media} /></div>
        )}
        {!loadError && !loading && media?.ok && media.kind === "audio" && (
          <div className="absolute inset-0 mx-auto max-w-[560px]"><AudioPreview info={media} path={path} /></div>
        )}
        {!loadError && !loading && media?.ok && media.kind === "pdf" && (
          <div className="absolute inset-0"><PdfPreview info={media} path={path} /></div>
        )}
        {!loadError && !loading && fileKind === "binary" && media?.ok && media.kind === "other" && (
          <div className="absolute inset-0"><CantPreview path={path} info={media} /></div>
        )}
        {!loadError && !loading && fileKind === "binary" && !media && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-8 text-center">
            <div className="tc-ui tc-mono text-[var(--text-muted)]">
              {t.file_editor_binary_title ?? "Binary file"}
            </div>
            <div className="tc-caption max-w-sm leading-relaxed">
              {t.file_editor_binary_hint ??
                "This file isn't text or a supported image format, so the editor can't render it."}
            </div>
          </div>
        )}
        {!loadError && !loading && fileKind === "text" && (
          <Suspense
            fallback={
              <div className="tc-meta absolute inset-0 flex items-center justify-center">
                {t.loading}
              </div>
            }
          >
            <CodeEditor
              path={path}
              value={content}
              language={guessLanguage(path)}
              theme={theme === "dark" ? "dark" : "light"}
              fontSize={13}
              lineHeight={20}
              paddingTop={12}
              paddingBottom={12}
              onChange={(v) => setContent(v)}
              onSave={() => void handleSave()}
              onReady={(handle) => {
                editorRef.current = handle;
                setEditorReady(true);
              }}
            />
          </Suspense>
        )}
      </div>
    </>
  );

  if (embedded) return <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--surface-pane)]">{inner}</div>;
  return (
    <PaneFrame label={fileName} title={fileName} glowKey={path} wide>
      {inner}
    </PaneFrame>
  );
}
