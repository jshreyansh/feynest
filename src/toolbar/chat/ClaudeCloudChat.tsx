import { useState } from "react";
import { Check, ExternalLink, Globe, Terminal } from "lucide-react";
import { openBringToMac } from "../../actions/cloudHandoff";
import { openCloudLiveView } from "../../actions/cloudLaunch";
import { CloudGlyph } from "../../components/CloudGlyph";
import { Button } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useChatDraftStore, useChatDraftText } from "../../stores/chatDraftStore";
import {
  useCloudExecution,
  useCloudExecutionStore,
  useCloudHydration,
  type ClaudeCloudFollowUpEntry,
} from "../../stores/cloudExecutionStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { chatFontStyle } from "./ChatTextSize";
import { ComposerBox, useAttachments } from "./Composer";
import { CloudSessionBar } from "./CloudSessionBar";

const EMPTY_FOLLOW_UPS: readonly ClaudeCloudFollowUpEntry[] = [];

function formatShortTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

/**
 * Post-consent Cloud Chat view for a linked Claude Cloud session.
 *
 * Once `claude --cloud` finishes its folder-trust / upload prompts and prints
 * its `claude.ai/code/session_...` link, the CLI exits. Instead of leaving a
 * dead shell underneath a cramped bar, this renders a clean Quiet Surface chat
 * timeline with a full bottom ComposerBox that queues follow-ups, plus 1-click
 * access to claude.ai, Bring to Mac, and the raw launch terminal log.
 */
export function ClaudeCloudChat({
  terminalId,
  compact = false,
}: {
  terminalId: string;
  compact?: boolean;
}) {
  useCloudHydration();
  const t = useT();
  const chatFontScale = usePreferencesStore((s) => s.chatFontScale);
  const execution = useCloudExecution(terminalId);
  const initialPrompt = useCloudExecutionStore((s) => s.initialPrompts[terminalId]);
  const followUps = useCloudExecutionStore((s) => s.claudeFollowUps[terminalId] ?? EMPTY_FOLLOW_UPS);
  const setShowTerminalLog = useCloudExecutionStore((s) => s.setShowTerminalLog);
  const sendClaudeFollowUp = useCloudExecutionStore((s) => s.sendClaudeFollowUp);
  const openVendorUrl = useCloudExecutionStore((s) => s.openVendorUrl);

  const [draft, setDraft] = useChatDraftText(terminalId);
  const [sending, setSending] = useState(false);
  const [opening, setOpening] = useState(false);
  const attachments = useAttachments(terminalId);

  const sessionId =
    execution?.location.kind === "vendor_cloud" ? execution.location.cloudSessionId : undefined;
  const cloudUrl =
    execution?.location.kind === "vendor_cloud" ? execution.location.cloudUrl : undefined;

  const canSend = draft.trim().length > 0 && !sending;

  const handleSubmit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      const result = await sendClaudeFollowUp(terminalId, text);
      if (result.ok) {
        useChatDraftStore.getState().clearDraft(terminalId);
      } else {
        useNotificationStore.getState().notify("warn", result.error ?? t.cloud_action_failed);
      }
    } finally {
      setSending(false);
    }
  };

  const handleOpenLiveView = () => {
    if (!cloudUrl) return;
    const result = openCloudLiveView(cloudUrl);
    if (!result.ok) {
      useNotificationStore.getState().notify("warn", result.error);
    }
  };

  const handleOpenWeb = async () => {
    if (!cloudUrl || opening) return;
    setOpening(true);
    try {
      const result = await openVendorUrl(cloudUrl);
      if (!result.ok) {
        useNotificationStore.getState().notify("warn", result.error ?? t.cloud_action_failed);
      }
    } finally {
      setOpening(false);
    }
  };

  const handleBringToMac = () => {
    if (!openBringToMac(terminalId)) {
      useNotificationStore.getState().notify("warn", t.cloud_folder_missing);
    }
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-[var(--surface-pane)]"
      data-claude-cloud-chat=""
      data-chat-surface=""
      style={chatFontStyle(chatFontScale)}
    >
      <CloudSessionBar
        terminalId={terminalId}
        hideInlineFollowUp
        hideSessionActions
        extraAction={
          <Button
            tone="quiet"
            onClick={() => setShowTerminalLog(terminalId, true)}
            title={t.cloud_show_terminal_log}
          >
            <Terminal size={12} aria-hidden="true" />
            {t.cloud_terminal_log}
          </Button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex w-full max-w-[740px] flex-col gap-4">
          {initialPrompt && (
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-[14px] border border-[var(--divider)] bg-[var(--surface-card)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                {initialPrompt}
              </div>
            </div>
          )}

          <div className="rounded-[12px] border border-[var(--divider)] bg-[var(--surface-card)] p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--surface-inset)] text-[var(--text-secondary)]">
                <CloudGlyph size={14} />
              </span>
              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                {t.cloud_claude_live_title}
              </span>
              {sessionId && (
                <span className="rounded bg-[var(--surface-inset)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                  {sessionId}
                </span>
              )}
            </div>
            <p className="mt-2 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
              {t.cloud_claude_live_body}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {cloudUrl && (
                <Button tone="primary" onClick={handleOpenLiveView}>
                  <Globe size={12} aria-hidden="true" />
                  {t.cloud_open_live_view}
                </Button>
              )}
              <Button onClick={handleBringToMac}>{t.cloud_bring_back}</Button>
              {cloudUrl && (
                <Button tone="quiet" busy={opening} onClick={() => void handleOpenWeb()}>
                  <ExternalLink size={12} aria-hidden="true" />
                  {t.cloud_open_claude_web}
                </Button>
              )}
            </div>
          </div>

          {followUps.map((entry) => (
            <div key={entry.id} className="flex flex-col items-end gap-1">
              <div className="max-w-[85%] rounded-[14px] border border-[var(--divider)] bg-[var(--surface-card)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                {entry.text}
              </div>
              <span className="inline-flex items-center gap-1 pr-1 text-[11px] text-[var(--text-muted)]">
                <Check size={11} aria-hidden="true" />
                {t.cloud_queued}
                {formatShortTime(entry.at) ? ` · ${formatShortTime(entry.at)}` : ""}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={compact ? "shrink-0 px-2 pb-2" : "shrink-0 px-3 pb-3"}>
        <div className="mx-auto w-full max-w-[740px]">
          <ComposerBox
            value={draft}
            onChange={setDraft}
            onSubmit={() => void handleSubmit()}
            placeholder={t.cloud_follow_up_placeholder}
            rows={compact ? 1 : 2}
            attachments={attachments}
            compact={compact}
            canSend={canSend}
            running={sending}
            agent="claude"
            settings={
              <span className="truncate px-1.5 text-[11.5px] text-[var(--text-muted)]">
                {t.cloud_claude_composer_hint}
              </span>
            }
          />
        </div>
      </div>
    </div>
  );
}
