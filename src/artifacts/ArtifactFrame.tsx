import { useEffect, useRef, useState } from "react";
import { artifactPageUrl, isSafeRelativePath, viewerFor, type ArtifactSummary } from "../../shared/artifacts";
import { BOARD_HANDOFF_PREFIX, type BoardCommentHandoff } from "../../shared/board";
import { useT } from "../i18n/useT";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import { useThemeStore } from "../stores/themeStore";
import { getSurfacePaperBridge } from "../surfaces/paperBridge";
import {
  ensureWorkdeskPartitionOnce,
  isArtifactPartitionEnsured,
  resetEnsuredArtifactPartitionsForTests,
  resolveArtifactWebviewPartition,
} from "./artifactPartition";

export { isArtifactPartitionEnsured, resetEnsuredArtifactPartitionsForTests };

type WebviewElement = HTMLElement & { reload: () => void };

/**
 * A Design Board comment as its page logged it, or null when it isn't one.
 * The page is untrusted: only plain fields of a sane size get through.
 */
export function parseBoardHandoff(message: string): BoardCommentHandoff | null {
  if (!message.startsWith(BOARD_HANDOFF_PREFIX) || message.length > 64_000) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(message.slice(BOARD_HANDOFF_PREFIX.length));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  const pct = (v: unknown) => (typeof v === "number" && v >= 0 && v <= 100 ? Math.round(v * 10) / 10 : null);
  const artboardId = typeof r.artboardId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(r.artboardId) ? r.artboardId : "";
  const artboardFile = isSafeRelativePath(r.artboardFile) ? line(r.artboardFile, 1024) : "";
  const comment = typeof r.comment === "string" ? r.comment.trim().slice(0, 4000) : "";
  const xPct = pct(r.xPct);
  const yPct = pct(r.yPct);
  if (!artboardId || !artboardFile || !comment || xPct === null || yPct === null) return null;
  const tweaks: Record<string, string> = {};
  if (r.tweaks && typeof r.tweaks === "object" && !Array.isArray(r.tweaks)) {
    for (const [name, value] of Object.entries(r.tweaks).slice(0, 50)) {
      if (/^(?:--[A-Za-z0-9_-]{1,64}|theme)$/.test(name) && typeof value === "string") tweaks[name] = line(value, 200);
    }
  }
  return {
    artboardId,
    artboardTitle: line(r.artboardTitle, 120) || artboardId,
    artboardFile,
    xPct,
    yPct,
    comment,
    ...(Object.keys(tweaks).length ? { tweaks } : {}),
  };
}

/**
 * An artifact's page, live: a `<webview>` on its workdesk's isolated sandbox
 * partition, served by the feynest-artifact scheme (electron/artifact-sandbox.ts).
 * Main gives it no preload and no Node, keeps it to its own folder and workdesk,
 * and blocks the internet unless the person allowed it. `stamp` moves on when
 * its files change, and the page reloads. A Design Board's page has no preload
 * either: a comment sent from it arrives as a console message, for `onBoardHandoff`.
 */
export function ArtifactFrame({
  artifact,
  stamp,
  version,
  className,
  hidden,
  workdeskId,
  partition,
  onDomReady,
  onBoardHandoff,
}: {
  artifact: ArtifactSummary;
  stamp: number;
  version?: number;
  className?: string;
  /** Kept loaded, not shown. */
  hidden?: boolean;
  /** Workdesk owning this artifact (used for Audit 1 per-workdesk partition isolation). */
  workdeskId?: string | null;
  /** Explicit partition override. */
  partition?: string;
  /** Called once `<webview>` finishes `dom-ready` (used by Living Paper `waking -> live`). */
  onDomReady?: () => void;
  onBoardHandoff?: (payload: BoardCommentHandoff) => void;
}) {
  const theme = useThemeStore((s) => s.theme);
  const ref = useRef<WebviewElement | null>(null);
  const ready = useRef(false);
  const onDomReadyRef = useRef(onDomReady);
  onDomReadyRef.current = onDomReady;
  const effectivePartition = resolveArtifactWebviewPartition(workdeskId, { explicitPartition: partition });
  const src = artifactPageUrl(artifact.key, artifact.manifest, { theme, version });
  const ensureFn = workdeskId ? getSurfacePaperBridge()?.ensureArtifactPartition : undefined;
  const needsPartitionEnsure = Boolean(
    workdeskId && typeof ensureFn === "function" && !isArtifactPartitionEnsured(effectivePartition),
  );
  const [partitionReady, setPartitionReady] = useState<boolean>(() => !needsPartitionEnsure);
  const readyToMount = partitionReady && !needsPartitionEnsure;

  useEffect(() => {
    if (!workdeskId || typeof ensureFn !== "function" || isArtifactPartitionEnsured(effectivePartition)) {
      setPartitionReady(true);
      return;
    }
    let cancelled = false;
    setPartitionReady(false);
    void ensureWorkdeskPartitionOnce(workdeskId, effectivePartition, ensureFn).then((ok) => {
      if (!cancelled && ok) setPartitionReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [workdeskId, effectivePartition, ensureFn]);

  useEffect(() => {
    if (!readyToMount) return;
    const el = ref.current;
    if (!el) return;
    const onReady = () => {
      ready.current = true;
      onDomReadyRef.current?.();
    };
    el.addEventListener("dom-ready", onReady);
    return () => el.removeEventListener("dom-ready", onReady);
  }, [effectivePartition, readyToMount]);

  const isBoard = viewerFor(artifact.manifest.entry) === "board";
  const handoff = useRef(onBoardHandoff);
  handoff.current = onBoardHandoff;
  useEffect(() => {
    if (!readyToMount) return;
    const el = ref.current;
    if (!el || !isBoard) return;
    const onConsole = (e: Event) => {
      const { message } = e as Event & { message?: unknown };
      if (!handoff.current || typeof message !== "string" || !message.startsWith(BOARD_HANDOFF_PREFIX)) return;
      const payload = parseBoardHandoff(message);
      if (payload) handoff.current(payload);
      else console.warn("[artifacts] a Design Board comment couldn't be read");
    };
    el.addEventListener("console-message", onConsole);
    return () => el.removeEventListener("console-message", onConsole);
  }, [isBoard, effectivePartition, readyToMount]);

  // Its files changed: the same address, read again.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (ready.current && version === undefined) ref.current?.reload();
  }, [stamp, version]);

  if (!readyToMount) {
    return (
      <div
        className={className ?? "h-full w-full"}
        data-artifact-partition-pending={effectivePartition}
        style={{
          backgroundColor: "var(--surface-pane)",
          visibility: hidden ? "hidden" : undefined,
          pointerEvents: hidden ? "none" : undefined,
        }}
      />
    );
  }

  return (
    <webview
      key={effectivePartition}
      ref={ref as React.Ref<HTMLElement>}
      src={src}
      partition={effectivePartition}
      className={className ?? "h-full w-full"}
      data-artifact-frame={artifact.key}
      style={{
        border: "none",
        backgroundColor: "var(--surface-pane)",
        colorScheme: "normal",
        visibility: hidden ? "hidden" : undefined,
        pointerEvents: hidden ? "none" : undefined,
      }}
    />
  );
}

/** The pill over a preview: sandboxed, and whether it may reach the internet. */
export function SandboxPill({ online }: { online: boolean }) {
  const t = useT();
  return (
    <span className="art-pill" data-online={online || undefined} title={t.art.sandboxHint}>
      <i aria-hidden="true" />
      {online ? t.art.sandboxOnline : t.art.sandboxOffline}
    </span>
  );
}

/** "2 min ago", in the person's language. */
export function useAgo(ms: number): string {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return agoWords(ms, now, t.art.ago);
}

export function agoWords(ms: number, now: number, w: { justNow: string; min: (n: number) => string; hours: (n: number) => string; yesterday: string }): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return w.justNow;
  const m = Math.round(s / 60);
  if (m < 60) return w.min(m);
  const h = Math.round(m / 60);
  if (h < 24) return w.hours(h);
  if (h < 48) return w.yesterday;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Who last changed it, as people see them. */
export function editorName(a: ArtifactSummary, you: string): string | undefined {
  const by = a.manifest.updatedBy ?? a.manifest.createdBy;
  if (!by) return undefined;
  if (by.agent === "person") return you;
  return by.name || by.agent;
}

/** The mark artifacts carry: two made pages, a picture on top (Pebbles). */
export function ArtifactGlyph({ size = 13 }: { size?: number }) {
  return <PebbleIcon name="artifacts" size={Math.round(size * 1.25)} />;
}
