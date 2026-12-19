import { useEffect, useRef, useState } from "react";
import { ARTIFACT_PARTITION, artifactPageUrl, type ArtifactSummary } from "../../shared/artifacts";
import { useT } from "../i18n/useT";
import { useThemeStore } from "../stores/themeStore";

type WebviewElement = HTMLElement & { reload: () => void };

/**
 * An artifact's page, live: a `<webview>` on its own partition, served by
 * the feynest-artifact scheme (electron/artifact-sandbox.ts). Main gives it
 * no preload and no Node, keeps it to its own folder, and blocks the
 * internet unless the person allowed it. `stamp` moves on when its files
 * change, and the page reloads.
 */
export function ArtifactFrame({ artifact, stamp, version, className }: { artifact: ArtifactSummary; stamp: number; version?: number; className?: string }) {
  const theme = useThemeStore((s) => s.theme);
  const ref = useRef<WebviewElement | null>(null);
  const ready = useRef(false);
  const src = artifactPageUrl(artifact.key, artifact.manifest, { theme, version });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onReady = () => { ready.current = true; };
    el.addEventListener("dom-ready", onReady);
    return () => el.removeEventListener("dom-ready", onReady);
  }, []);
  // Its files changed: the same address, read again.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (ready.current && version === undefined) ref.current?.reload();
  }, [stamp, version]);
  return (
    <webview
      ref={ref as React.Ref<HTMLElement>}
      src={src}
      partition={ARTIFACT_PARTITION}
      // Links that open a window reach main's handler, which opens http(s) in the browser and nothing else.
      {...({ allowpopups: "true" } as Record<string, string>)}
      className={className ?? "h-full w-full"}
      data-artifact-frame={artifact.key}
      style={{ border: "none", backgroundColor: theme === "light" ? "#ffffff" : "#1a1918", colorScheme: "normal" }}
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

/** The ◆ mark artifacts carry. */
export function ArtifactGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" className="shrink-0">
      <path d="M8 1.8 14.2 8 8 14.2 1.8 8z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <path d="M8 5.2 10.8 8 8 10.8 5.2 8z" fill="currentColor" />
    </svg>
  );
}
