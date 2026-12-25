import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkerDaemonSession, WorkerDaemonStatus } from "../../shared/worker-daemon";
import { useT } from "../i18n/useT";
import { Button, ConfirmDialog, SectionHeader, StatusChip, Switch } from "./ui/parts";

const REFRESH_MS = 5000;

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  wuu: "Wuu",
  kimi: "Kimi",
};

function formatProvider(provider: string | undefined, fallback: string): string {
  if (!provider) return fallback;
  return PROVIDER_LABELS[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

function folderBasename(cwd: string): string {
  const trimmed = cwd.replace(/[\\/]+$/, "");
  if (!trimmed) return cwd || "/";
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed;
}

function formatUptime(startedAt: number, now: number): string {
  const secs = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

/**
 * The background service that keeps agents running after Feynest quits:
 * on/off switch, live status, list of running background workers, and controls
 * to stop one worker or the whole service.
 */
export function WorkerServiceSettings() {
  const t = useT().worker_service;
  const [status, setStatus] = useState<WorkerDaemonStatus | null>(null);
  const [asking, setAsking] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [stoppingIds, setStoppingIds] = useState<Record<string, boolean>>({});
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
      let pollAgain = false;
      try {
        const next = await read();
        pollAgain = Boolean(next?.enabled || next?.connected || next?.incompatible);
      } catch (e) {
        if (mounted.current) setError(e instanceof Error ? e.message : String(e));
      }
      if (mounted.current && pollAgain) {
        timer = window.setTimeout(() => void tick(), REFRESH_MS);
      }
    };
    void tick();
    return () => {
      mounted.current = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [read]);

  const toggleEnabled = async (nextEnabled: boolean) => {
    if (!window.feynest?.daemon?.setEnabled) return;
    setToggling(true);
    setError(null);
    try {
      const updated = await window.feynest.daemon.setEnabled(nextEnabled);
      if (mounted.current) setStatus(updated);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current) setToggling(false);
    }
  };

  const stopWorker = async (session: WorkerDaemonSession) => {
    if (!window.feynest?.daemon?.stopSession) return;
    const key = session.instanceId ?? session.terminalId;
    setStoppingIds((prev) => ({ ...prev, [key]: true }));
    setError(null);
    try {
      const { ok } = await window.feynest.daemon.stopSession(session.terminalId, session.instanceId);
      if (!ok && mounted.current) setError(t.stopWorkerFailed);
      await read();
    } catch (e) {
      if (mounted.current) {
        setError(`${t.stopWorkerFailed} ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      if (mounted.current) {
        setStoppingIds((prev) => {
          const copy = { ...prev };
          delete copy[key];
          return copy;
        });
      }
    }
  };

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

  if (!status) return null;
  const available = status.available ?? status.enabled;
  const old = status.incompatible ?? null;
  const running = status.connected || old !== null;
  if (!available && !status.enabled && !running) return null;

  const liveSessions = status.sessions.filter((s) => s.alive);
  const live = status.liveCount + (old?.liveCount ?? 0);
  const envOverride = status.envOverride ?? null;
  const now = Date.now();

  const chipTone = old ? "warn" : running ? "ok" : "neutral";
  const chipText = old
    ? t.oldVersion
    : running
      ? t.running
      : status.enabled
        ? t.standby
        : t.off;
  const summaryText = old
    ? t.oldVersionDesc
    : status.enabled
      ? t.desc
      : t.offDesc;

  return (
    <section aria-label={t.title} className="flex flex-col gap-3">
      <SectionHeader label={t.title} />

      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-[var(--text-primary)]">{t.toggleLabel}</div>
          <p className="mt-0.5 text-[12px] leading-snug text-[var(--text-secondary)]">
            {envOverride === "on"
              ? t.envLockedOn
              : envOverride === "off"
                ? t.envLockedOff
                : t.toggleDesc}
          </p>
        </div>
        <Switch
          checked={status.enabled}
          disabled={toggling || envOverride !== null || !available}
          label={t.toggleLabel}
          onChange={(next) => void toggleEnabled(next)}
        />
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-[240px]">
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--text-primary)]">
            <StatusChip tone={chipTone}>{chipText}</StatusChip>
            {running && <span role="status">{t.agents(live)}</span>}
          </div>
          <p className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">{summaryText}</p>
        </div>
        {running && (
          <Button tone="danger" size="sm" busy={stopping} onClick={() => setAsking(true)}>
            {t.stop}
          </Button>
        )}
      </div>

      {liveSessions.length > 0 && (
        <ul
          aria-label={t.title}
          className="divide-y divide-[var(--divider)] overflow-hidden rounded-[var(--radius-card)] bg-[var(--surface-inset)]"
        >
          {liveSessions.map((session) => {
            const key = session.instanceId ?? session.terminalId;
            const agentLabel = formatProvider(session.provider, t.unknownAgent);
            const folder = folderBasename(session.cwd);
            const busy = Boolean(stoppingIds[key] || session.closing);
            return (
              <li
                key={key}
                className="flex items-center justify-between gap-3 px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-[var(--text-primary)]">
                    <span className="font-medium">{agentLabel}</span>
                    <span
                      className="truncate text-[12px] text-[var(--text-secondary)]"
                      title={session.cwd}
                    >
                      {folder}
                    </span>
                    {session.closing && <StatusChip tone="warn">{t.closing}</StatusChip>}
                  </div>
                  <div
                    className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--text-metadata)] tabular-nums"
                    style={{ fontFamily: "var(--font-mono)" }}
                  >
                    <span>PID {session.pid}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatUptime(session.startedAt, now)}</span>
                  </div>
                </div>
                <Button
                  tone="quiet"
                  size="sm"
                  busy={busy}
                  disabled={busy}
                  aria-label={t.stopWorkerNamed(`${agentLabel} (${folder})`)}
                  onClick={() => void stopWorker(session)}
                >
                  {t.stopWorker}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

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
