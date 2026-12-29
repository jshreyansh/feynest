import { useCallback, useEffect, useMemo, useRef } from "react";
import { Maximize2, X } from "lucide-react";
import { internetAllowed } from "../../shared/artifacts";
import { formatFileSize } from "../../shared/file-tiles";
import { TileResizer } from "../canvas/TileResizer";
import { TileFarLabel, TileMoveSurface, useZoomedOut } from "../canvas/TileFarChrome";
import { FILE_TILE_MIN, removeFileTile } from "../files/fileTileActions";
import { useT } from "../i18n/useT";
import { useArtifactAt } from "../stores/artifactsStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useCanvasStore } from "../stores/canvasStore";
import { useFileTileStore } from "../stores/fileTileStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useNearScreen } from "../canvas/useNearScreen";
import { openNodeFullScreen } from "../workdesk/workdeskModeSwitch";
import { createHoverWakeController } from "../surfaces/hoverWake";
import {
  PinLiveButton,
  SurfacePaperOverlay,
  useSurfaceRevealFade,
} from "../surfaces/SurfacePaperOverlay";
import {
  artifactSurfaceId,
  hydrateLivingPaperFlag,
  registerSurfaceRuntimeHandle,
  useSurfaceLeaseStore,
} from "../surfaces/surfaceLeaseStore";
import { ensureLivingPaperGovernor } from "../surfaces/surfaceLifecycleDriver";
import { ArtifactFrame, ArtifactGlyph, SandboxPill, editorName, useAgo } from "./ArtifactFrame";
import { markPageUsed, registerPage, setPageWanted, useLivePagesStore } from "./livePages";
import "./artifacts.css";

/**
 * An artifact on the canvas (docs/architecture/artifacts.md, piece 7): a
 * file tile for its artifact.json, showing its page live in its workdesk's
 * isolated sandbox. The header drags; the page is for using (nodrag, nowheel).
 * Zoomed out, or while its page isn't leased (Living Paper / livePages.ts),
 * its paper snapshot / thumbnail stands in.
 */
export function ArtifactTileNode({ tileId, path }: { tileId: string; path: string }) {
  const t = useT();
  const far = useZoomedOut();
  const tile = useFileTileStore((s) => s.tiles[tileId]);
  const workdeskId = useCanvasRegistryStore((s) => s.activeCanvasId);
  const { artifact, stamp, settled } = useArtifactAt(workdeskId, path);
  const surfaceId = artifactSurfaceId(tileId);
  const livingPaper = useSurfaceLeaseStore((s) => s.livingPaperEnabled);
  const surface = useSurfaceLeaseStore((s) => s.surfaces[surfaceId]);
  const pinned = useSurfaceLeaseStore((s) => Boolean(s.pinnedIds[surfaceId]));
  const redactedReason = useSurfaceLeaseStore((s) => s.redactedReasons[surfaceId] ?? null);

  useEffect(() => {
    void hydrateLivingPaperFlag();
  }, []);

  useEffect(() => {
    if (livingPaper) ensureLivingPaperGovernor();
  }, [livingPaper]);

  const handleResizeEnd = useCallback(
    (_e: unknown, p: { x: number; y: number; width: number; height: number }) => {
      useFileTileStore.getState().update(tileId, { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), h: Math.round(p.height) });
    },
    [tileId],
  );
  const previewRef = useRef<HTMLDivElement>(null);
  const frameWrapRef = useRef<HTMLDivElement>(null);
  const gridMode = useWorkdeskViewStore((s) => s.mode === "grid");
  const near = useNearScreen(tile);
  const legacyLive = useLivePagesStore((s) => tileId in s.live);
  useEffect(() => registerPage(tileId, () => isPlaying(previewRef.current?.querySelector("webview"))), [tileId]);
  const wanted = !!artifact && near && !far && !gridMode;
  useEffect(() => setPageWanted(tileId, wanted), [tileId, wanted]);

  // Register artifact tile in the unified Living Paper lease broker.
  useEffect(() => {
    if (!artifact) return;
    const unregister = useSurfaceLeaseStore.getState().registerSurface({
      surfaceId,
      kind: "artifact",
      workdeskId: workdeskId ?? "default",
      initialState: near && !far && !gridMode ? "live" : "paper",
      snapshot: {
        snapshotPath: artifact.thumbnail,
        capturedAt: artifact.modified || null,
        url: artifact.url,
      },
    });
    return unregister;
    // Re-register only when tile identity / workdesk changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceId, workdeskId, artifact?.key]);

  // Keep artifact thumbnail metadata synced into the Living Paper broker.
  // Note: `artifact.unsaved` indicates on-disk files differ from the last
  // version snapshot (files are already safely on disk), NOT unsaved in-page
  // form input — so it must NOT mark the tile protected from Living Paper.
  useEffect(() => {
    if (!artifact) return;
    const store = useSurfaceLeaseStore.getState();
    if (artifact.thumbnail && !store.surfaces[surfaceId]?.snapshot.snapshotPath) {
      store.updateSnapshot(surfaceId, {
        snapshotPath: artifact.thumbnail,
        capturedAt: artifact.modified || null,
      });
    }
  }, [surfaceId, artifact?.thumbnail, artifact?.modified]);

  // Failsafe timer so waking never stalls behind the paper overlay (> 1,000 ms).
  const surfaceState = livingPaper
    ? (surface?.state ?? "paper")
    : legacyLive
      ? "live"
      : "paper";
  const { showOverlay: revealOverlay, fading: paperFading } = useSurfaceRevealFade(
    livingPaper && !!artifact && !far,
    surfaceState,
  );
  useEffect(() => {
    if (!livingPaper || surfaceState !== "waking") return;
    const timer = window.setTimeout(() => {
      useSurfaceLeaseStore.getState().markSurfaceLive(surfaceId);
    }, 1_000);
    return () => window.clearTimeout(timer);
  }, [livingPaper, surfaceState, surfaceId]);

  const live = livingPaper
    ? surfaceState === "live" || surfaceState === "pinned" || surfaceState === "waking" || surfaceState === "frozen"
    : legacyLive;

  // Register live artifact `<webview>` runtime handle so frozen->live wakes
  // unhide DOM synchronously (<= 300 ms) and idle demotion captures guarded paper.
  useEffect(() => {
    if (!livingPaper || !artifact || !live) return;
    return registerSurfaceRuntimeHandle({
      surfaceId,
      kind: "artifact",
      workdeskId: workdeskId ?? "default",
      getWebContentsId: () => {
        try {
          const wv = previewRef.current?.querySelector("webview") as
            | (Element & { getWebContentsId?: () => number })
            | null;
          return wv?.getWebContentsId?.() ?? null;
        } catch {
          return null;
        }
      },
      getCssSize: () => (tile ? { width: tile.w, height: tile.h } : null),
      revealSync: () => {
        const wrap = frameWrapRef.current;
        if (wrap) {
          wrap.style.visibility = "";
          wrap.style.contentVisibility = "";
          wrap.style.pointerEvents = "";
        }
        const wv = previewRef.current?.querySelector("webview") as HTMLElement | null;
        if (wv) {
          wv.style.visibility = "";
          wv.style.contentVisibility = "";
          wv.style.pointerEvents = "";
        }
      },
    });
  }, [livingPaper, artifact?.key, live, surfaceId, workdeskId, tile?.w, tile?.h]);

  const hoverWake = useMemo(
    () =>
      createHoverWakeController({
        canWake: () => !far && !gridMode && !useCanvasStore.getState().isAnimating,
        onWake: () => {
          useSurfaceLeaseStore.getState().wakeSurface(surfaceId, "hover");
        },
      }),
    [far, gridMode, surfaceId],
  );
  useEffect(() => () => hoverWake.cancel(), [hoverWake]);

  const edited = useAgo(artifact?.modified ?? 0);
  if (!tile) return null;
  const open = () => openNodeFullScreen({ kind: "file", path });
  const m = artifact?.manifest;
  const title = m?.title ?? path.split("/").slice(-2, -1)[0] ?? path;
  const who = artifact ? editorName(artifact, t.art.person) : undefined;
  const folderRel = artifact ? `artifacts/${artifact.dir.split("/").pop()}` : "";

  const surfaceLeased = livingPaper
    ? surfaceState === "live" || surfaceState === "pinned" || surfaceState === "waking"
    : legacyLive;
  const showPaperOverlay = revealOverlay && !!artifact && !far;
  const paperUrl = surface?.snapshot.snapshotPath ?? artifact?.thumbnail ?? null;
  const paperCapturedAt = surface?.snapshot.capturedAt ?? artifact?.modified ?? null;

  return (
    <>
      <TileResizer minWidth={FILE_TILE_MIN.w} minHeight={FILE_TILE_MIN.h} onResizeEnd={handleResizeEnd} />
      {far && (
        <>
          <TileFarLabel width={tile.w} icon={<span className="art-mark"><ArtifactGlyph /></span>} title={title} onOpen={open} onFullScreen={open} />
          <TileMoveSurface onOpen={open} />
        </>
      )}
      <div
        className="art-tile flex h-full w-full flex-col overflow-hidden rounded-lg border"
        data-record-node={`file:${tile.id}`}
        data-artifact-tile={artifact?.key ?? ""}
        data-surface-tile="1"
        data-surface-state={surfaceState}
        data-surface-leased={surfaceLeased ? "true" : "false"}
      >
        <div
          className="art-th @container"
          data-scene-box-select-block
          onDoubleClick={(e) => {
            e.stopPropagation();
            open();
          }}
        >
          <span className="art-mark"><ArtifactGlyph /></span>
          <span className="art-name" title={artifact?.dir ?? path}>{title}</span>
          {m && <span className="art-badge @max-[300px]:hidden">{t.art.kindBadge(m.kind)}</span>}
          {m && <span className="art-meta @max-[380px]:hidden">{formatFileSize(m.size)} · {t.art.versionN(m.version)}</span>}
          {artifact?.unsaved && <span className="art-unsaved" title={t.art.unsavedHint} />}
          <span className="flex-1" />
          {livingPaper && artifact && (
            <PinLiveButton
              className="nodrag"
              pinned={pinned}
              onToggle={() => useSurfaceLeaseStore.getState().togglePinLive(surfaceId)}
            />
          )}
          <button
            type="button"
            className="nodrag art-ib"
            data-tile-fullscreen=""
            title={t.tile_open_full_screen_hint}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              open();
            }}
          >
            <Maximize2 size={11} strokeWidth={1.8} aria-hidden="true" />
            <span className="@max-[260px]:hidden">{t.art.open}</span>
          </button>
          <button
            type="button"
            className="nodrag tc-rail-btn inline-flex h-6 w-6 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[color-mix(in_srgb,var(--red)_14%,transparent)] hover:text-[var(--red)]"
            data-file-close=""
            aria-label={t.file_tile_remove}
            title={t.file_tile_remove_hint}
            onMouseDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              removeFileTile(tile.id);
            }}
          >
            <X size={12} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
        <div
          ref={previewRef}
          className="nodrag nowheel art-preview"
          data-scene-box-select-block
          onFocusCapture={() => markPageUsed(tileId)}
          onPointerDownCapture={() => {
            if (livingPaper && surfaceState === "frozen") {
              useSurfaceLeaseStore.getState().wakeSurface(surfaceId, "focus", { immediateLive: true });
            }
          }}
        >
          {!artifact && settled && (
            <div className="art-empty">
              <b>{t.art.missing}</b>
              <span>{t.art.missingHint}</span>
            </div>
          )}
          {!artifact && !settled && <div className="art-empty">{t.loading}</div>}
          {!livingPaper && artifact && (far || !live) && artifact.thumbnail && (
            <img className="art-thumbimg" src={artifact.thumbnail} alt="" draggable={false} />
          )}
          {!livingPaper && artifact && !live && !artifact.thumbnail && (
            <div className="art-empty"><ArtifactGlyph size={22} /></div>
          )}
          {livingPaper && artifact && far && artifact.thumbnail && (
            <img className="art-thumbimg" src={artifact.thumbnail} alt="" draggable={false} />
          )}
          {artifact && live && (
            livingPaper ? (
              <div
                ref={frameWrapRef}
                className="absolute inset-0"
                style={
                  surfaceState === "frozen"
                    ? { visibility: "hidden", contentVisibility: "hidden", pointerEvents: "none" }
                    : undefined
                }
              >
                <ArtifactFrame
                  artifact={artifact}
                  stamp={stamp}
                  workdeskId={workdeskId}
                  hidden={(far && !!artifact.thumbnail) || surfaceState === "frozen"}
                  onDomReady={() => {
                    const st = useSurfaceLeaseStore.getState();
                    if (!st.livingPaperEnabled || st.surfaces[surfaceId]?.state !== "waking") return;
                    window.requestAnimationFrame(() => {
                      const cur = useSurfaceLeaseStore.getState();
                      if (cur.surfaces[surfaceId]?.state === "waking") {
                        cur.markSurfaceLive(surfaceId);
                      }
                    });
                  }}
                />
              </div>
            ) : (
              <ArtifactFrame
                artifact={artifact}
                stamp={stamp}
                workdeskId={workdeskId}
                hidden={far && !!artifact.thumbnail}
              />
            )
          )}
          {showPaperOverlay && (
            <SurfacePaperOverlay
              state={surfaceState}
              title={title}
              paperUrl={paperUrl}
              capturedAt={paperCapturedAt}
              redactedReason={redactedReason}
              kind="artifact"
              fading={paperFading}
              onWakeClick={() => {
                useSurfaceLeaseStore.getState().wakeSurface(surfaceId, "focus");
              }}
              onPointerEnter={(e) => hoverWake.onPointerEnter(e.clientX, e.clientY)}
              onPointerMove={(e) => hoverWake.onPointerMove(e.clientX, e.clientY)}
              onPointerLeave={() => hoverWake.onPointerLeave()}
            />
          )}
          {artifact && <SandboxPill online={internetAllowed(artifact.manifest)} />}
        </div>
        {artifact && m && (
          <div className="art-tf @container">
            <VersionDots n={m.version} />
            <span className="truncate">{t.art.versionN(m.version)} · {t.art.edited(edited, who)}</span>
            <span className="flex-1" />
            <span className="art-path @max-[360px]:hidden">{folderRel}</span>
          </div>
        )}
      </div>
    </>
  );
}

/** Whether a page is playing sound. A page still loading can't say, and isn't. */
function isPlaying(page: Element | null | undefined): boolean {
  try {
    return (page as (Element & { isCurrentlyAudible?: () => boolean }) | null | undefined)?.isCurrentlyAudible?.() ?? false;
  } catch {
    return false;
  }
}

/** One dot a version, the last ten. */
export function VersionDots({ n }: { n: number }) {
  return (
    <span className="art-vers" aria-hidden="true">
      {Array.from({ length: Math.min(10, Math.max(1, n)) }, (_, i) => <i key={i} />)}
    </span>
  );
}
