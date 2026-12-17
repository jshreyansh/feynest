import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { formatFileSize } from "../../shared/file-tiles";
import { useT } from "../i18n/useT";
import { useFileTileStore, type FileTileData } from "../stores/fileTileStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { FileKindIcon } from "../canvas/FileTileNode";
import { removeFileTile } from "../files/fileTileActions";
import { fileName } from "../files/FilePreview";
import { useFileInfo, versionedUrl } from "../files/useFileInfo";

/**
 * The grid's Files row: every file shown on the canvas, as a card with its
 * preview. A video plays muted while the pointer is over it; a card opens
 * the file full size in a tab, where it plays with sound and edits.
 */

export function useFileTiles(): FileTileData[] {
  const tiles = useFileTileStore((s) => s.tiles);
  return Object.values(tiles);
}

export function FileCardView({ tile }: { tile: FileTileData }) {
  const t = useT();
  const { info } = useFileInfo(tile.path);
  const kind = info?.ok ? info.kind : null;
  const videoRef = useRef<HTMLVideoElement>(null);
  return (
    <div className="tc-overview-card-wrap" data-closable="" data-drag-key={`file:${tile.path}`}>
      <button
        type="button"
        className="tc-overview-card tc-overview-file"
        onClick={() => useWorkdeskViewStore.getState().openFile(tile.path)}
        onMouseEnter={() => {
          const v = videoRef.current;
          if (v) {
            v.muted = true;
            void v.play().catch(() => {});
          }
        }}
        onMouseLeave={() => videoRef.current?.pause()}
      >
        <div className="tc-overview-card-top">
          <FileKindIcon kind={kind} />
          <span className="truncate">{fileKindLabel(tile.path, t.overview_kind.files)}</span>
          {info?.ok && (
            <span className="ml-auto shrink-0 pl-1 text-[11px] tabular-nums text-[var(--text-muted)]">{formatFileSize(info.size)}</span>
          )}
        </div>
        <span className="tc-overview-card-name">{fileName(tile.path)}</span>
        <div className="tc-overview-file-preview relative min-h-0 flex-1 overflow-hidden">
          {info && !info.ok && (
            <div className="flex h-full items-center justify-center px-3 text-center text-[12px] text-[var(--text-muted)]">{t.file_tile_missing_title}</div>
          )}
          {info?.ok && kind === "image" && (
            <img src={versionedUrl(info)} alt="" className="h-full w-full object-cover" draggable={false} />
          )}
          {info?.ok && kind === "video" && (
            <video ref={videoRef} src={versionedUrl(info)} className="h-full w-full bg-black object-cover" preload="metadata" muted loop playsInline />
          )}
          {info?.ok && kind === "text" && <TextLines path={tile.path} modified={info.modified} />}
          {info?.ok && (kind === "pdf" || kind === "audio" || kind === "other") && (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 text-[12px] text-[var(--text-muted)]">
              <span className="scale-[1.6]"><FileKindIcon kind={kind} /></span>
              <span className="mt-1.5">{kind === "pdf" ? "PDF" : kind === "audio" ? t.file_tile_audio : t.file_tile_no_preview}</span>
            </div>
          )}
        </div>
      </button>
      <button
        type="button"
        className="tc-overview-card-close"
        data-overview-close=""
        aria-label={t.file_tile_remove}
        title={t.file_tile_remove_hint}
        onClick={(e) => {
          e.stopPropagation();
          removeFileTile(tile.id);
        }}
      >
        <X size={13} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </div>
  );
}

/** A file's kind by its extension (PDF, MP3), else "File". */
function fileKindLabel(path: string, fallback: string) {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : fallback;
}

/** The first lines of a text file, as the card's preview. */
function TextLines({ path, modified }: { path: string; modified: number }) {
  const [lines, setLines] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    void window.feynest.fs.readFile(path).then((result) => {
      if (cancelled) return;
      if ("content" in result && typeof result.content === "string") setLines(result.content.split("\n").slice(0, 12));
    });
    return () => {
      cancelled = true;
    };
  }, [path, modified]);
  return (
    <pre className="tc-mono h-full overflow-hidden whitespace-pre px-3 py-2.5 text-[11px] leading-[1.6] text-[var(--text-secondary)]">
      {lines.join("\n")}
    </pre>
  );
}
