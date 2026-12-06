import { create } from "zustand";
import type { UpdateEventInfo } from "../types";
import type { UpdateCheckOutcome } from "../../shared/updater-types";
import { useNotificationStore } from "./notificationStore";
import { useLocaleStore } from "./localeStore";
import { en } from "../i18n/en";
import { zh } from "../i18n/zh";

export type UpdateStatus = "idle" | "checking" | "downloading" | "ready" | "error";

/** What the last check you asked for found, when it found nothing to download. */
export type CheckResult = "up-to-date" | "failed" | "misplaced" | null;

interface UpdaterStore {
  status: UpdateStatus;
  info: UpdateEventInfo | null;
  downloadPercent: number;
  errorMessage: string | null;
  checked: CheckResult;
}

export const useUpdaterStore = create<UpdaterStore>((set) => ({
  status: "idle",
  info: null,
  downloadPercent: 0,
  errorMessage: null,
  checked: null,
}));

/**
 * Checks now, for Settings and the update dialog alike. A newer version
 * arrives as events (downloading, ready, error); otherwise the result is kept
 * in `checked`, so whichever of the two is open can say what happened.
 */
export async function checkForUpdates(): Promise<void> {
  // Already on its way, or ready: that's the answer, and checking would hide it.
  const now = useUpdaterStore.getState().status;
  if (now === "downloading" || now === "ready") return;
  useUpdaterStore.setState({ status: "checking", errorMessage: null, checked: null });
  let outcome: UpdateCheckOutcome;
  try {
    outcome = await window.feynest.updater.check();
  } catch {
    outcome = "skipped";
  }
  if (useUpdaterStore.getState().status !== "checking") return;
  useUpdaterStore.setState({
    status: "idle",
    checked: outcome === "up-to-date" ? "up-to-date" : outcome === "not-in-applications" ? "misplaced" : outcome === "skipped" ? "failed" : null,
  });
}

export function initUpdaterListeners(): () => void {
  if (!window.feynest?.updater) {
    return () => {};
  }

  const cleanups: (() => void)[] = [];

  cleanups.push(
    window.feynest.updater.onUpdateAvailable((info) => {
      useUpdaterStore.setState({ status: "downloading", info, downloadPercent: 0, checked: null });
    }),
  );

  cleanups.push(
    window.feynest.updater.onDownloadProgress((progress) => {
      useUpdaterStore.setState({ downloadPercent: progress.percent });
    }),
  );

  // Catch up on anything main decided before these listeners existed. Without
  // it, a broadcast that arrived during renderer boot was lost outright: no
  // toolbar button, no dialog, and a downloaded update unreachable until the
  // next check half an hour later.
  void window.feynest.updater
    .getState?.()
    .then((snapshot) => {
      if (!snapshot || snapshot.status === "idle") return;
      // Only fill a gap. A live event that landed while this was in flight is
      // newer than the snapshot and must not be overwritten by it.
      if (useUpdaterStore.getState().status !== "idle") return;
      useUpdaterStore.setState({
        status: snapshot.status,
        info: snapshot.info,
        downloadPercent: snapshot.downloadPercent,
        errorMessage: snapshot.errorMessage,
      });
    })
    .catch(() => {
      // An older main process has no such handler. Events still work.
    });

  cleanups.push(
    window.feynest.updater.onUpdateDownloaded((info) => {
      useUpdaterStore.setState({ status: "ready", info, downloadPercent: 100 });
    }),
  );

  cleanups.push(
    window.feynest.updater.onError((error) => {
      useUpdaterStore.setState({ status: "error", errorMessage: error.message });
    }),
  );

  if (window.feynest.updater.onLocationWarning) {
    cleanups.push(
      window.feynest.updater.onLocationWarning(() => {
        const locale = useLocaleStore.getState().locale;
        const dict = locale === "zh" ? { ...en, ...zh } : en;
        useNotificationStore
          .getState()
          .notify("warn", dict.update_location_warning);
      }),
    );
  }

  return () => cleanups.forEach((fn) => fn());
}
