import { useManagerChatStore } from "../stores/managerChatStore";
import { useNotificationStore } from "../stores/notificationStore";
import { getTranslations } from "../i18n/useT";
import { confirmAsync } from "../components/ui/confirmAsync";

const running = (id: string) => (useManagerChatStore.getState().transcripts[id]?.jobs ?? []).filter((j) => j.state === "running");
export const hasRunningChatJobs = (id: string): boolean => running(id).length > 0;

/** A stop request is not an end: retain the owning process until every job confirms. */
export async function stopChatJobs(terminalId: string, timeoutMs = 15_000): Promise<boolean> {
  const jobs = running(terminalId);
  if (!jobs.length) return true;
  if (jobs.some((j) => !j.canStop)) return false;
  let finish!: (ok: boolean) => void;
  const ended = new Promise<boolean>((resolve) => { finish = resolve; });
  const confirmed = () => {
    const all = useManagerChatStore.getState().transcripts[terminalId]?.jobs ?? [];
    return !running(terminalId).length && jobs.every((j) => all.some((end) => end.id === j.id && end.state !== "running" && !end.connectionLost));
  };
  const unsubscribe = useManagerChatStore.subscribe(() => { if (confirmed()) finish(true); });
  const timer = window.setTimeout(() => finish(false), timeoutMs);
  try {
    const accepted = await Promise.all(jobs.map((j) => window.feynest.chat.stopJob(terminalId, j.id).catch(() => false)));
    if (accepted.some((ok) => !ok)) finish(false);
    else if (confirmed()) finish(true);
    return await ended;
  } finally { window.clearTimeout(timer); unsubscribe(); }
}

const leaving = new Map<string, Promise<boolean>>();
/** Shared by canvas, tabs, manager/API close and mode switching. Keep preserves the owner. */
export function settleChatJobsBeforeLeaving(terminalId: string, action: "close" | "switch"): Promise<boolean> {
  const pending = leaving.get(terminalId);
  if (pending) return pending;
  const run = (async () => {
    const jobs = running(terminalId);
    if (!jobs.length) return true;
    const t = getTranslations();
    const unsupported = jobs.some((j) => !j.canStop);
    const stop = await confirmAsync({ title: t.jobBar.leaveTitle,
      body: unsupported ? t.jobBar.unsupportedLeave : t.jobBar.leaveBody(jobs.length),
      confirmLabel: action === "close" ? t.jobBar.stopClose : t.jobBar.stopSwitch,
      cancelLabel: t.jobBar.keep, focusCancel: true, disableConfirm: unsupported, confirmTone: "danger" });
    if (!stop) return false;
    const ended = await stopChatJobs(terminalId);
    if (!ended) useNotificationStore.getState().notify("warn", t.jobBar.waitingStop);
    return ended;
  })().finally(() => leaving.delete(terminalId));
  leaving.set(terminalId, run);
  return run;
}
