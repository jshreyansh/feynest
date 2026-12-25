import { isAllowedVendorCloudUrl, vendorCloudPageInfo, type CloudVendor } from "./execution-target";
import type {
  MobileAwaySummary,
  MobileAwaySummaryItem,
  MobilePullIntent,
  MobileThread,
} from "./mobile-protocol";

/**
 * Pure builder for the "While you were away" Cloud return summary.
 * Shared across Electron main and the mobile app (zero Node/Electron/React deps).
 */
export function buildAwaySummary(opts: {
  threads: readonly Pick<MobileThread, "terminalId" | "workdeskId" | "name" | "execution">[];
  pullIntents: readonly MobilePullIntent[];
  now?: number;
}): MobileAwaySummary {
  const generatedAt = opts.now ?? Date.now();
  const threadById = new Map(opts.threads.map((t) => [t.terminalId, t]));

  const finished: MobileAwaySummaryItem[] = [];
  const needsReview: MobileAwaySummaryItem[] = [];
  const failed: MobileAwaySummaryItem[] = [];

  // Track (terminalId, bucket) already covered by a pull intent so we don't duplicate entries.
  const covered = new Set<string>();

  for (const intent of opts.pullIntents) {
    if (
      intent.status === "pending" ||
      intent.status === "waiting_host" ||
      intent.status === "accepted" ||
      intent.status === "running" ||
      intent.status === "cancelled"
    ) {
      continue;
    }
    const thread = threadById.get(intent.terminalId);
    const execution = thread?.execution;
    const provider: CloudVendor =
      intent.provider ??
      (execution?.kind === "vendor_cloud" && execution.provider ? execution.provider : "codex");
    const page = vendorCloudPageInfo(provider, execution?.cloudUrl);
    const safeUrl = isAllowedVendorCloudUrl(page.url) ? page.url : undefined;
    const title = intent.threadName ?? thread?.name ?? `${provider[0].toUpperCase()}${provider.slice(1)} Cloud`;
    const workdeskId = intent.workdeskId ?? thread?.workdeskId;

    if (intent.status === "completed") {
      const target = intent.resultBranch ?? intent.worktreeLabel ?? "a separate worktree";
      covered.add(`${intent.terminalId}:finished`);
      finished.push({
        id: `pull:${intent.intentId}`,
        terminalId: intent.terminalId,
        ...(workdeskId ? { workdeskId } : {}),
        title,
        provider,
        bucket: "finished",
        detail: `Pulled into ${target} (not merged)`,
        at: intent.updatedAt,
        intentId: intent.intentId,
        ...(intent.resultBranch ? { resultBranch: intent.resultBranch } : {}),
        ...(intent.worktreeLabel ? { worktreeLabel: intent.worktreeLabel } : {}),
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        ...(page.externalOnly ? { openInBrowserRecommended: true } : {}),
      });
    } else if (intent.status === "needs_review") {
      covered.add(`${intent.terminalId}:needs_review`);
      needsReview.push({
        id: `pull:${intent.intentId}`,
        terminalId: intent.terminalId,
        ...(workdeskId ? { workdeskId } : {}),
        title,
        provider,
        bucket: "needs_review",
        detail: intent.reason ?? "Pull paused for your review on Mac.",
        at: intent.updatedAt,
        intentId: intent.intentId,
        ...(intent.resultBranch ? { resultBranch: intent.resultBranch } : {}),
        ...(intent.worktreeLabel ? { worktreeLabel: intent.worktreeLabel } : {}),
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        ...(page.externalOnly ? { openInBrowserRecommended: true } : {}),
      });
    } else if (intent.status === "failed" || intent.status === "expired") {
      covered.add(`${intent.terminalId}:failed`);
      failed.push({
        id: `pull:${intent.intentId}`,
        terminalId: intent.terminalId,
        ...(workdeskId ? { workdeskId } : {}),
        title,
        provider,
        bucket: "failed",
        detail:
          intent.reason ??
          (intent.status === "expired"
            ? "Pull request expired before your Mac could run it."
            : "Pull into a separate worktree failed."),
        at: intent.updatedAt,
        intentId: intent.intentId,
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        openInBrowserRecommended: true,
      });
    }
  }

  for (const thread of opts.threads) {
    const execution = thread.execution;
    if (!execution || execution.kind !== "vendor_cloud" || !execution.provider) continue;
    const provider = execution.provider;
    const page = vendorCloudPageInfo(provider, execution.cloudUrl);
    const safeUrl = isAllowedVendorCloudUrl(page.url) ? page.url : undefined;

    // Claude's launch PTY exiting does not mean the Cloud run finished.
    const state = provider === "claude" && execution.remoteState === "finished" ? "unknown" : execution.remoteState;

    if (state === "finished" && !covered.has(`${thread.terminalId}:finished`)) {
      finished.push({
        id: `cloud:${thread.terminalId}:finished`,
        terminalId: thread.terminalId,
        ...(thread.workdeskId ? { workdeskId: thread.workdeskId } : {}),
        title: thread.name,
        provider,
        bucket: "finished",
        detail: execution.reason ?? "Finished in Cloud.",
        at: execution.lastConfirmedAt,
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        ...(page.externalOnly ? { openInBrowserRecommended: true } : {}),
      });
    } else if (state === "waiting_human" && !covered.has(`${thread.terminalId}:needs_review`)) {
      needsReview.push({
        id: `cloud:${thread.terminalId}:needs_review`,
        terminalId: thread.terminalId,
        ...(thread.workdeskId ? { workdeskId: thread.workdeskId } : {}),
        title: thread.name,
        provider,
        bucket: "needs_review",
        detail: execution.reason ?? "Needs your input or approval.",
        at: execution.lastConfirmedAt,
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        ...(page.externalOnly ? { openInBrowserRecommended: true } : {}),
      });
    } else if (state === "failed" && !covered.has(`${thread.terminalId}:failed`)) {
      failed.push({
        id: `cloud:${thread.terminalId}:failed`,
        terminalId: thread.terminalId,
        ...(thread.workdeskId ? { workdeskId: thread.workdeskId } : {}),
        title: thread.name,
        provider,
        bucket: "failed",
        detail: execution.reason ?? "Cloud session failed.",
        at: execution.lastConfirmedAt,
        ...(safeUrl ? { browserUrl: safeUrl, browserLabel: page.label } : {}),
        openInBrowserRecommended: true,
      });
    }
  }

  const byNewest = (a: MobileAwaySummaryItem, b: MobileAwaySummaryItem) => (b.at ?? 0) - (a.at ?? 0);
  finished.sort(byNewest);
  needsReview.sort(byNewest);
  failed.sort(byNewest);

  return {
    generatedAt,
    finished: finished.slice(0, 20),
    needsReview: needsReview.slice(0, 20),
    failed: failed.slice(0, 20),
  };
}

export function awaySummaryTotal(summary: MobileAwaySummary | null | undefined): number {
  if (!summary) return 0;
  return summary.finished.length + summary.needsReview.length + summary.failed.length;
}

/** Concise one-line headline such as "1 finished · 2 need review · 1 failed", or null when empty. */
export function formatAwaySummaryHeadline(summary: MobileAwaySummary | null | undefined): string | null {
  if (!summary) return null;
  const parts: string[] = [];
  if (summary.finished.length > 0) parts.push(`${summary.finished.length} finished`);
  if (summary.needsReview.length > 0) {
    parts.push(`${summary.needsReview.length} ${summary.needsReview.length === 1 ? "needs review" : "need review"}`);
  }
  if (summary.failed.length > 0) parts.push(`${summary.failed.length} failed`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
