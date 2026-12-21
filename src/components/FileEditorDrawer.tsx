import { PanelMinimise } from "../workdesk/panels/PanelMinimise";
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

function PlainFileEditor({ embedded }: { embedded?: { path: string; onClose: () => void } }) {
  const t = useT();
  const drawerPath = useCanvasStore((s) => s.fileEditorPath);
  const path = embedded ? embedded.path : drawerPath;
  const closeDrawer = useCanvasStore((s) => s.closeFileEditor);
  const close = embedded ? embedded.onClose : closeDrawer;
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

  const handleClose = useCallback(async () => {
    if (dirty) {
      const ok = await confirmAsync({
        title: t.file_editor_discard_confirm,
        body: t.file_editor_discard_body,
        confirmLabel: t.file_editor_discard_action,
        confirmTone: "danger",
        focusCancel: true,
      });
      if (!ok) return;
    }
    const backTo = !embedded ? useCanvasPageStore.getState().returnToolId : null;
    close();
    if (backTo) useCanvasPageStore.getState().openTool(backTo);
  }, [dirty, close, embedded, t]);

  // All tasks or a finished chat opened in the pane: the file gives way
  // (asking first if it has unsaved changes).
  useEffect(() => {
    if (page && !embedded && path) void handleClose();
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const relPath = path;

  const inner = (
    <>
      {/* Header */}
      <div data-panel-bar="" className="shrink-0 flex h-[var(--pane-header-height)] items-center gap-2 px-3 border-b border-[var(--divider)] bg-[var(--surface-pane)]">
        {returnToolId && (
          <button
            type="button"
            className="tc-meta flex shrink-0 items-center gap-1 rounded-md px-2 h-6 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors"
            onClick={() => void handleClose()}
            title={`${t.nav_files} (Esc)`}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10.5 3.5L6 8l4.5 4.5" />
            </svg>
            {t.nav_files}
          </button>
        )}
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span
            className="tc-ui tc-mono text-[var(--text-primary)] truncate"
            title={relPath}
          >
            {fileName}
          </span>
          {dirty && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0"
              title={t.file_editor_dirty ?? "Unsaved changes"}
            />
          )}
          <span className="tc-caption tc-mono truncate" title={relPath}>
            {relPath}
          </span>
        </div>

        <button
          className="tc-meta tc-mono flex items-center gap-1 px-2 h-6 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors disabled:opacity-50"
          onClick={() => void handleSave()}
          // Save is only meaningful for text — image / binary modes
          // have no editable buffer, so we hide the button outright
          // instead of leaving it as a disabled stub that suggests
          // "save would do something if only…".
          disabled={!dirty || saving || fileKind !== "text"}
          style={{
            display: fileKind === "text" ? undefined : "none",
          }}
          title={t.file_editor_save ?? "Save (⌘S)"}
        >
          {saving
            ? (t.file_editor_saving ?? "saving…")
            : (t.file_editor_save ?? "Save")}
        </button>

        <button
          className="tc-meta flex items-center gap-1 px-2 h-6 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors"
          data-grid-back-canvas={embedded ? "" : undefined}
          onClick={() => {
            useCanvasPageStore.getState().clearReturnTool();
            showFileOnCanvasFromAnywhere(path);
          }}
          title={t.file_tile_show_on_canvas_hint}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
            <rect x="2" y="2" width="12" height="12" rx="2" />
            <path d="M8 5.5v5M5.5 8h5" />
          </svg>
          {t.file_tile_canvas}
        </button>

        {!embedded && <PaneAsideButton />}
        <PanelMinimise />

        <button
          className="flex items-center justify-center w-6 h-6 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors"
          onClick={handleClose}
          title={t.file_editor_close ?? "Close (Esc)"}
        >
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
            <path
              d="M2.5 2.5L7.5 7.5M7.5 2.5L2.5 7.5"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
            />
          </svg>
        </button>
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
