import { useMemo } from "react";
import { contextSizeLevel, terminalCompactBlocker, type TerminalCompactBlocker } from "../../shared/context-size";
import { ContextSizeChip } from "../components/ContextSizeChip";
import { useT } from "../i18n/useT";
import { useManagerTranscript } from "../stores/managerChatStore";
import { useTerminalRuntimeStore } from "./terminalRuntimeStore";
import { currentManagerId, startManager } from "../actions/managerSeat";
import { openChatHandoff } from "../actions/chatHandoff";
import { createTerminalInScene } from "../actions/terminalSceneActions";
import { getLivePtyId } from "../actions/terminalLookup";
import type { TerminalData } from "../types";

/** What a new manager is told when the old one's session got too large. */
export const FRESH_MANAGER_MESSAGE =
  "You're taking over from the previous manager of this workdesk: its session grew very large, and every step re-read all of it. Start from the handover note, check list_tasks for what's in progress, and use recall for anything the note doesn't cover.";

/** The short follow-up a fresh worker starts with. */
export function freshWorkerPrompt(terminalId: string, title: string | undefined): string {
  const who = title ? `terminal ${terminalId} ("${title}")` : `terminal ${terminalId}`;
  return `You're continuing the work of ${who} in this folder: its session grew very large. Use recall to see what it was asked and what it did, then carry on from there, keeping your own context small.`;
}

/**
 * Start fresh (T-16): the manager hands over to a new manager of the same
 * agent, which starts from the handover note; a worker gets a new agent in
 * its folder with a short follow-up. The old one keeps running until closed.
 */
export function startFreshFrom(
  terminal: Pick<TerminalData, "id" | "type" | "customTitle">,
  home: { projectId: string; worktreeId: string },
): void {
  if (currentManagerId() === terminal.id) {
    startManager(terminal.type, { ...home, firstMessage: FRESH_MANAGER_MESSAGE });
    return;
  }
  createTerminalInScene({ ...home, type: terminal.type, initialPrompt: freshWorkerPrompt(terminal.id, terminal.customTitle || undefined) });
}

/** Whether a terminal's context is past the first warning level, for places that only show a line when there's something to say. */
export function useLargeContext(terminalId: string, chatMode: boolean): boolean {
  const fromTelemetry = useTerminalRuntimeStore((s) => s.terminals[terminalId]?.telemetry?.context_tokens);
  const transcript = useManagerTranscript(chatMode ? terminalId : null);
  const used = chatMode ? (transcript.contextStale ? null : transcript.context?.used ?? null) : fromTelemetry;
  const level = contextSizeLevel(used);
  return level === "large" || level === "very_large";
}

/**
 * T-16: the size chip on a terminal tile's header. A tile in chat mode shows
 * its chat's reading; otherwise the reading telemetry takes from the
 * agent's session file.
 */
export function TerminalContextChip({
  terminal,
  projectId,
  worktreeId,
  responsive,
}: {
  terminal: Pick<TerminalData, "id" | "type" | "chatMode" | "customTitle">;
  projectId: string;
  worktreeId: string;
  responsive?: "composer" | "tile";
}) {
  const t = useT();
  const telemetry = useTerminalRuntimeStore((s) => s.terminals[terminal.id]?.telemetry ?? null);
  const transcript = useManagerTranscript(terminal.chatMode ? terminal.id : null);
  const isManager = currentManagerId() === terminal.id;

  const reasonText = (reason: TerminalCompactBlocker | "invalid" | "failed" | undefined, detail?: string): string => {
    switch (reason) {
      case "busy": return t.context_compact_busy;
      case "draft": return t.context_compact_draft;
      case "not_attached": return t.context_compact_detached;
      case "not_running": return t.context_compact_not_running;
      case "unsupported": return t.context_compact_unsupported;
      default: return detail ?? t.chat_compact_failed;
    }
  };

  const chat = !!terminal.chatMode;
  const used = chat ? (transcript.contextStale ? null : transcript.context?.used ?? null) : telemetry?.context_tokens ?? null;

  const blocked = useMemo(() => {
    if (chat) {
      if (!transcript.contextControls?.compact) return t.context_compact_unsupported;
      const busy = transcript.running || transcript.approvals.length > 0 || transcript.questions.length > 0
        || transcript.jobs.some((j) => j.state === "running") || transcript.compaction?.status === "running";
      return busy ? t.chat_compact_wait : null;
    }
    if (!telemetry) return t.context_compact_detached;
    // Unsent typing and whether the agent still runs are checked in the main process when asked.
    const reason = terminalCompactBlocker(telemetry, false, true);
    return reason ? reasonText(reason) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, transcript, telemetry, t]);

  const onCompact = async (): Promise<string | null> => {
    if (chat) {
      const result = await window.feynest.chat.compact(terminal.id);
      return result.ok ? null : result.reason ?? t.chat_compact_failed;
    }
    const ptyId = getLivePtyId(terminal.id);
    if (ptyId === null) return t.context_compact_detached;
    const result = await window.feynest.composer.compactAgent(terminal.id, ptyId);
    return result.ok ? null : reasonText(result.reason, result.detail);
  };

  const onStartFresh = () => startFreshFrom(terminal, { projectId, worktreeId });

  return (
    <ContextSizeChip
      used={used}
      placement="below"
      responsive={responsive}
      compactBlocked={blocked}
      onCompact={onCompact}
      freshHint={isManager ? t.context_start_fresh_manager : t.context_start_fresh_worker}
      onStartFresh={onStartFresh}
      onContinueElsewhere={() => openChatHandoff(terminal.id, "context")}
    />
  );
}
