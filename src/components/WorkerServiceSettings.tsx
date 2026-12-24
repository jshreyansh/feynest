import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkerDaemonStatus } from "../../shared/worker-daemon";
import { useT } from "../i18n/useT";
import { Button, ConfirmDialog, SectionHeader, StatusChip } from "./ui/parts";

const REFRESH_MS = 5000;

/**
 * The background service that keeps agents running after Feynest quits: what
 * it is doing, and a way to stop it. Nothing at all while the service is off.
 */
export function WorkerServiceSettings() {
  const t = useT().worker_service;
  const [status, setStatus] = useState<WorkerDaemonStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const read = useCallback(async (): Promise<WorkerDaemonStatus | null> => {
    const next = (await window.feynest?.daemon?.status()) ?? null;
    if (mounted.current) setStatus(next);
    return next;
  }, []);

  useEffect(() => {
    mounted.current = true;
    let timer: number | undefined;
    const tick = async () => {
      let enabled = false;
      try {
        enabled = (await read())?.enabled ?? false;
      } catch (e) {
        if (mounted.current) setError(e instanceof Error ? e.message : String(e));
      }
      // Off can't change while the app runs, so only a service that's on is asked again.
      if (mounted.current && enabled) timer = window.setTimeout(() => void tick(), REFRESH_MS);
    };
    void tick();
    return () => {
      mounted.current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [read]);

  const stop = async () => {
    setAsking(false);
    setStopping(true);
    setError(null);
    try {
      const { ok } = await window.feynest.daemon.shutdown();
      if (!ok) setError(t.stopFailed);
      await read();
    } catch (e) {
      setError(`${t.stopFailed} ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (mounted.current) setStopping(false);
    }
  };

  if (!status?.enabled) return null;
  const old = status.incompatible ?? null;
  const live = status.liveCount + (old?.liveCount ?? 0);
  const running = status.connected || old !== null;

  return (
    <section aria-label={t.title} className="flex flex-col gap-2">
      <SectionHeader label={t.title} />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--text-primary)]">
            <StatusChip tone={old ? "warn" : running ? "ok" : "neutral"}>{old ? t.oldVersion : running ? t.running : t.notRunning}</StatusChip>
            {running && <span role="status">{t.agents(live)}</span>}
          </div>
          <p className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">{old ? t.oldVersionDesc : t.desc}</p>
        </div>
        {running && (
          <Button tone="danger" busy={stopping} onClick={() => setAsking(true)}>
            {t.stop}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[12px] text-[var(--status-err-ink)]">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking}
        title={t.confirmTitle}
        body={t.confirmBody(live)}
        confirmLabel={t.stop}
        confirmTone="danger"
        focusCancel
        onCancel={() => setAsking(false)}
        onConfirm={() => void stop()}
      />
    </section>
  );
}
