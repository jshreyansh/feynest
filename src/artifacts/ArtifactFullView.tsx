import { useEffect, useState } from "react";
import { FolderOpen, RotateCcw, X } from "lucide-react";
import { internetAllowed, type ArtifactSummary, type ArtifactVersion } from "../../shared/artifacts";
import { formatFileSize } from "../../shared/file-tiles";
import { PaneAsideButton, PaneFrame } from "../components/PaneFrame";
import { confirmAsync } from "../components/ui/confirmAsync";
import { useT } from "../i18n/useT";
import { useArtifactAt, useArtifactsStore } from "../stores/artifactsStore";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useNotificationStore } from "../stores/notificationStore";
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
      if (e.key !== "Escape") return;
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
  const imported = m.origin === "imported";
  const newest = versions && versions.length ? versions[versions.length - 1].n : m.version;

  return (
    <div className="art-full flex min-h-0 flex-1 flex-col" data-artifact-full={artifact.key}>
      <div className="art-fbar" data-panel-bar="">
        <span className="art-mark"><ArtifactGlyph /></span>
        <span className="art-name" title={artifact.dir}>{m.title}</span>
        <span className="art-badge">{w.kindBadge(m.kind)}</span>
        <span className="art-meta">{formatFileSize(m.size)} · {w.versionN(m.version)}</span>
        {artifact.unsaved && <span className="art-unsaved-pill" title={w.unsavedHint}>{w.unsaved}</span>}
        <span className="flex-1" />
        <button
          type="button"
          role="switch"
          aria-checked={online}
          className="art-ib"
          data-artifact-internet=""
          disabled={busy !== null || imported}
          title={imported ? w.internetImported : w.allowInternetHint}
          onClick={() => void toggleNet()}
        >
          {w.allowInternet}
          <span className="art-tog" data-on={online || undefined} aria-hidden="true" />
        </button>
        <button type="button" className="art-ib" data-tone="primary" disabled={busy !== null} onClick={() => void save()} data-artifact-save="">
          {busy === "save" ? w.saving : w.saveVersion}
        </button>
        <button type="button" className="art-ib" data-grid-back-canvas={embedded ? "" : undefined} onClick={() => showArtifactOnCanvas(artifact)} title={t.file_tile_show_on_canvas_hint}>
          {t.file_tile_canvas}
        </button>
        <button type="button" className="art-ib" onClick={() => revealArtifact(artifact)} title={w.reveal} aria-label={w.reveal}>
          <FolderOpen size={13} aria-hidden="true" />
        </button>
        {!embedded && <PaneAsideButton />}
        <button type="button" className="art-ib" onClick={onClose} title={w.close} aria-label={w.close}><X size={12} /></button>
      </div>
      <div className="art-fbody">
        <aside className="art-vlist" aria-label={w.versions}>
          <div className="art-cap">{w.versions}</div>
          <button type="button" className="art-vrow" aria-current={viewing === null || undefined} onClick={() => setViewing(null)}>
            <span className="t">{w.live}{artifact.unsaved ? " ·" : ""} {artifact.unsaved && <i className="art-unsaved" />}</span>
            <span className="d">{artifact.unsaved ? w.unsavedHint : w.liveHint}</span>
          </button>
          {(versions ?? []).slice().reverse().map((v) => {
            const by = v.by ? (v.by.agent === "person" ? w.person : v.by.name || v.by.agent) : undefined;
            return (
              <div key={v.n} className="art-vrow-wrap" aria-current={viewing === v.n || undefined}>
                <button type="button" className="art-vrow" aria-current={viewing === v.n || undefined} onClick={() => setViewing(v.n)} data-artifact-version={v.n}>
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
          <ArtifactFrame key={viewing ?? "live"} artifact={artifact} stamp={stamp} version={viewing ?? undefined} />
          <SandboxPill online={online} />
        </div>
      </div>
    </div>
  );
}
