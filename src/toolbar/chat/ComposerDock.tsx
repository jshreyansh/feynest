import { useCallback, useEffect, useMemo, useState } from "react";
import type { BugReport, BugReportsApi } from "../../../shared/bug-report";
import { useT } from "../../i18n/useT";
import { useAskStore } from "../../stores/askStore";
import { Activity } from "./Activity";
import { frontAsk, mergeReportAsks, needsYouView, withoutOwnStuck, type DockAsk } from "./dockModel";
import { NeedsYou } from "./NeedsYou";
import { QueuedStrip } from "./QueuedStrip";
import { RepeatOffer } from "./RepeatOffer";
import { useDockAsks, useManagedWorkdesk } from "./useDockAsks";
import { useJobBarUi } from "./useJobBar";
import "./composerDock.css";

type Dict = ReturnType<typeof useT>;

function bugReportsApi(): BugReportsApi | undefined {
  return (window.feynest as { bugReports?: BugReportsApi } | undefined)?.bugReports;
}

/** Subscribes to agent-drafted bug reports from preload when the bug-report IPC surface is present. */
function useAgentBugReports(): readonly BugReport[] {
  const [reports, setReports] = useState<readonly BugReport[]>([]);
  useEffect(() => {
    const api = bugReportsApi();
    if (!api) return;
    let alive = true;
    void api
      .list()
      .then((res) => {
        if (alive && res.ok && Array.isArray(res.data)) setReports(res.data);
      })
      .catch(() => {});
    const off = api.onChanged((next) => {
      if (alive) setReports(next);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);
  return reports;
}

/**
 * Context-aware placeholder for the composer while an ask is open:
 * - Own fallback (`afterTurn`) question: typing replies directly to it.
 * - Own blocking ask (mid-turn question or approval): typing queues behind it.
 * - Otherwise falls back to the caller's default placeholder.
 */
export function dockPlaceholder(
  terminalId: string,
  asks: readonly DockAsk[],
  fallback: string,
  t: Dict,
): string {
  const own = asks.find((a) => a.kind === "chat" && a.ask.terminalId === terminalId);
  if (!own || own.kind !== "chat") return fallback;
  if (own.ask.kind === "question" && own.ask.question.afterTurn) return t.dock.replying;
  return t.dock.heldMessage;
}

/**
 * The unified dock above every chat's composer (Track A2 / Design Board v4):
 *   1. NeedsYou  — one front ask at a time (`‹ 1 of N ▾ ›`), foldable to 1 bar
 *   2. Queued    — 1 compact line with 5s Undo when no ask is open & Activity is closed
 *   3. Activity  — 1 quiet 36px status strip expanding to tasks/parts/workers/shells/monitors/queued
 *
 * All three sit seamlessly inside ONE continuous 22px floating glass squircle
 * object (`.tc-dock-unified`) inside ComposerBox's single `.tc-composer-sheets`
 * scroll owner so the composer always stays reachable on big, small, and shrunk tiles.
 */
export function ComposerDock({
  terminalId,
  agent,
  holder,
  typing = false,
  scrolledUp = false,
  interruptsOnSendNow = false,
  failureShown = false,
  onSendNow,
}: {
  terminalId: string;
  agent: string;
  holder?: string;
  typing?: boolean;
  scrolledUp?: boolean;
  interruptsOnSendNow?: boolean;
  /** The chat's failure or limit card is up, just above: its own "is stuck" isn't said again. */
  failureShown?: boolean;
  onSendNow: (id: string) => void;
}) {
  const { tree, tray, asks: baseAsks, names, types } = useDockAsks(terminalId);
  const managesWorkdesk = useManagedWorkdesk(terminalId);
  const reports = useAgentBugReports();
  const [hiddenReports, setHiddenReports] = useState<ReadonlySet<string>>(() => new Set());
  const reading = useAskStore((s) => s.reading[terminalId]);

  const visibleReports = useMemo(
    () => (hiddenReports.size === 0 ? reports : reports.filter((r) => !hiddenReports.has(r.id))),
    [reports, hiddenReports],
  );

  const asks = useMemo(() => {
    const filtered = failureShown ? withoutOwnStuck(baseAsks, terminalId) : baseAsks;
    if (visibleReports.length === 0) return filtered;
    return mergeReportAsks(filtered, visibleReports, {
      chat: terminalId,
      tree,
      tasks: tray.rows.map((r) => r.task),
      managesWorkdesk,
    });
  }, [baseAsks, failureShown, terminalId, visibleReports, tree, tray.rows, managesWorkdesk]);

  const front = useMemo(() => frontAsk(asks, reading), [asks, reading]);
  const chosenView = useAskStore((s) => s.views[terminalId]);
  const activityOpen = useJobBarUi((s) => !!s.open[terminalId]);

  const askOpen = asks.length > 0 && needsYouView(chosenView, { typing, scrolledUp }) === "open";
  const showQueuedStrip = !askOpen && !activityOpen;

  const jumpToAsk = (key: string) => {
    useAskStore.getState().read(terminalId, key);
    useAskStore.getState().setView(terminalId, "open");
    useJobBarUi.getState().setOpen(terminalId, false);
  };

  const dismissReport = useCallback((reportId: string) => {
    setHiddenReports((prev) => {
      const next = new Set(prev);
      next.add(reportId);
      return next;
    });
    const api = bugReportsApi();
    if (api) void api.discard(reportId).catch(() => {});
  }, []);

  return (
    <div
      className="tc-dock-unified"
      data-ask-open={askOpen || undefined}
      data-activity-open={activityOpen || undefined}
    >
      <NeedsYou
        terminalId={terminalId}
        agent={agent}
        asks={asks}
        front={front}
        names={names}
        types={types}
        typing={typing}
        scrolledUp={scrolledUp}
        onOpenActivityFold={() => useJobBarUi.getState().setOpen(terminalId, false)}
        onDismissReport={dismissReport}
      />
      {showQueuedStrip && (
        <QueuedStrip
          terminalId={terminalId}
          interruptsOnSendNow={interruptsOnSendNow}
          onSendNow={onSendNow}
        />
      )}
      <RepeatOffer terminalId={terminalId} hidden={askOpen} />
      <Activity
        terminalId={terminalId}
        agent={agent}
        tray={tray}
        asks={asks}
        holder={holder}
        askOpen={askOpen}
        typing={typing}
        scrolledUp={scrolledUp}
        interruptsOnSendNow={interruptsOnSendNow}
        onSendNow={onSendNow}
        onJumpToAsk={jumpToAsk}
      />
    </div>
  );
}
