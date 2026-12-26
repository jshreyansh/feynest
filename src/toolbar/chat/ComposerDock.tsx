import type { ChatAttachmentInfo } from "../../../shared/chat-events";
import { useMemo } from "react";
import { useT } from "../../i18n/useT";
import { useAskStore } from "../../stores/askStore";
import { Activity } from "./Activity";
import { frontAsk, needsYouView, withoutOwnStuck, type DockAsk } from "./dockModel";
import { NeedsYou } from "./NeedsYou";
import { QueuedStrip } from "./QueuedStrip";
import { useDockAsks } from "./useDockAsks";
import { useJobBarUi } from "./useJobBar";
import "./composerDock.css";

type Dict = ReturnType<typeof useT>;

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
 * The unified dock above every chat's composer (T-114):
 *   1. NeedsYou  — one front ask at a time (`‹ 1 of N ▾ ›`), foldable to 1 bar
 *   2. Queued    — 1 compact line when no ask is open & Activity is closed
 *   3. Activity  — 1 quiet line expanding to tasks/parts/workers/shells/monitors/queued
 *
 * All three live inside ComposerBox's single `.tc-composer-sheets` scroll owner
 * so the composer always stays reachable, even in narrow split panes (~380px).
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
  onSendNow: (text: string, attachments?: ChatAttachmentInfo[]) => void;
}) {
  const { tray, asks: all, front: first, names, types } = useDockAsks(terminalId);
  const reading = useAskStore((s) => s.reading[terminalId]);
  const asks = useMemo(() => (failureShown ? withoutOwnStuck(all, terminalId) : all), [all, failureShown, terminalId]);
  const front = asks === all ? first : frontAsk(asks, reading);
  const chosenView = useAskStore((s) => s.views[terminalId]);
  const activityOpen = useJobBarUi((s) => !!s.open[terminalId]);

  const askOpen = asks.length > 0 && needsYouView(chosenView, { typing, scrolledUp }) === "open";
  const showQueuedStrip = !askOpen && !activityOpen;

  const jumpToAsk = (key: string) => {
    useAskStore.getState().read(terminalId, key);
    useAskStore.getState().setView(terminalId, "open");
    useJobBarUi.getState().setOpen(terminalId, false);
  };

  return (
    <>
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
      />
      {showQueuedStrip && (
        <QueuedStrip
          terminalId={terminalId}
          interruptsOnSendNow={interruptsOnSendNow}
          onSendNow={onSendNow}
        />
      )}
      <Activity
        terminalId={terminalId}
        agent={agent}
        tray={tray}
        asks={asks}
        holder={holder}
        askOpen={askOpen}
        interruptsOnSendNow={interruptsOnSendNow}
        onSendNow={onSendNow}
        onJumpToAsk={jumpToAsk}
      />
    </>
  );
}
