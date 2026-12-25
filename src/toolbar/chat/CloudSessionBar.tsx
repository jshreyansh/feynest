import { useId, useState, type ReactNode } from "react";
import { Info } from "lucide-react";
import { executionControlSupport } from "../../../shared/agent-capabilities";
import {
  isAllowedVendorCloudUrl,
  type CloudVendor,
  type ExecutionTargetV1,
  type VendorCloudOp,
  type VendorCloudProfile,
} from "../../../shared/execution-target";
import { openBringToMac } from "../../actions/cloudHandoff";
import { openCloudLiveView } from "../../actions/cloudLaunch";
import { CloudGlyph, CloudStatusBadge } from "../../components/CloudGlyph";
import { Button, StatusChip, TextInput } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { isClaudeCloudLinked, useCloudExecution, useCloudExecutionStore, useCloudHydration } from "../../stores/cloudExecutionStore";
import { formatHandoffStage, useActiveHandoff, useHandoffHydration } from "../../stores/handoffStore";

export const CLOUD_LABEL: Record<CloudVendor, string> = {
  claude: "Claude Cloud",
  codex: "Codex Cloud",
  antigravity: "Antigravity Cloud",
};

export interface CloudBarModel {
  provider: CloudVendor;
  starting: boolean;
  /** The session's page, when it's one we may open. */
  openUrl: string | null;
  followUp: boolean;
  /** There is a session, so there may be something pushed to bring to this Mac. */
  bringToMac: boolean;
  /** Claude can bring its conversation back too. */
  bringBack: boolean;
  /** Claude is still asking in its terminal, or hasn't said which session it made. */
  awaitingConsent: boolean;
  hidesTokenUsage: boolean;
}

/** What the bar may show. An action is offered only once its operation is proven for that vendor. */
export function cloudBarModel(
  execution: ExecutionTargetV1 | null | undefined,
  profiles: Record<CloudVendor, VendorCloudProfile>,
): CloudBarModel | null {
  if (execution?.location.kind !== "vendor_cloud") return null;
  const { provider, cloudUrl, cloudSessionId } = execution.location;
  const profile = profiles[provider];
  const proven = (op: VendorCloudOp) => profile.ops[op].support === "proven";
  // Codex follow-ups go through its chat box and Antigravity's through its terminal.
  const linked = provider === "claude" && !!cloudSessionId;
  return {
    provider,
    starting: execution.observation.remoteState === "starting",
    openUrl: cloudUrl && isAllowedVendorCloudUrl(cloudUrl) ? cloudUrl : null,
    followUp: linked && proven("sendFollowUp"),
    bringToMac: !!cloudSessionId,
    bringBack: linked && proven("pullTranscript"),
    awaitingConsent: provider === "claude" && !cloudSessionId,
    hidesTokenUsage: profile.hidesTokenUsage === true,
  };
}

/** Whether this terminal's usage readout would only ever say zero. */
export function useHidesTokenUsage(terminalId: string): boolean {
  const execution = useCloudExecution(terminalId);
  const profiles = useCloudExecutionStore((s) => s.profiles);
  return cloudBarModel(execution, profiles)?.hidesTokenUsage ?? false;
}

/** Says a session runs in a vendor's Cloud, how it's doing, and what can be done from here. */
export function CloudSessionBar({
  terminalId,
  hideInlineFollowUp = false,
  hideSessionActions = false,
  extraAction,
}: {
  terminalId: string;
  hideInlineFollowUp?: boolean;
  hideSessionActions?: boolean;
  extraAction?: ReactNode;
}) {
  useCloudHydration();
  useHandoffHydration();
  const execution = useCloudExecution(terminalId);
  const profiles = useCloudExecutionStore((s) => s.profiles);
  const showTerminalLog = useCloudExecutionStore((s) => Boolean(s.showTerminalLog[terminalId]));
  const setShowTerminalLog = useCloudExecutionStore((s) => s.setShowTerminalLog);
  const t = useT();
  const model = cloudBarModel(execution, profiles);
  const resolvedExtra =
    extraAction ??
    (isClaudeCloudLinked(execution) && showTerminalLog ? (
      <Button tone="quiet" onClick={() => setShowTerminalLog(terminalId, false)}>
        {t.cloud_back_to_chat}
      </Button>
    ) : null);
  // Keyed, so a half-written follow-up never moves to another session.
  return execution && model ? (
    <CloudSessionBarView
      key={terminalId}
      terminalId={terminalId}
      execution={execution}
      model={model}
      hideInlineFollowUp={hideInlineFollowUp}
      hideSessionActions={hideSessionActions}
      extraAction={resolvedExtra}
    />
  ) : null;
}

/** The bar itself, from what it may show. */
export function CloudSessionBarView({
  terminalId,
  execution,
  model,
  hideInlineFollowUp = false,
  hideSessionActions = false,
  extraAction,
}: {
  terminalId: string;
  execution: ExecutionTargetV1;
  model: CloudBarModel;
  hideInlineFollowUp?: boolean;
  hideSessionActions?: boolean;
  extraAction?: ReactNode;
}) {
  const t = useT();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"open" | "followUp" | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const handoff = useActiveHandoff(terminalId);
  const store = useCloudExecutionStore.getState();

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<{ ok: boolean; error?: string }>, done?: () => void) => {
    if (busy) return;
    setBusy(kind);
    setOutcome(null);
    const result = await work();
    setBusy(null);
    if (result.ok) done?.();
    else setOutcome(result.error ?? t.cloud_action_failed);
  };

  const queue = () => {
    if (!draft.trim()) return;
    void run("followUp", () => store.sendClaudeFollowUp(terminalId, draft), () => setDraft(""));
  };

  const bringToMac = () => setOutcome(openBringToMac(terminalId) ? null : t.cloud_folder_missing);

  const failed = execution.observation.remoteState === "failed";
  const reason = failed ? execution.observation.reason : undefined;
  // One line at most: what to do, or not do, right now.
  const hint = failed
    ? null
    : model.awaitingConsent
      ? t.cloud_claude_consent
      : model.provider === "codex" && model.starting
        ? t.cloud_codex_starting
        : null;
  const controlNote = executionControlSupport(model.provider, "vendor_cloud").note;
  const about = [
    t.cloud_mac_tools,
    ...(controlNote ? [controlNote] : []),
    ...(model.provider === "antigravity" ? [t.cloud_antigravity_note] : []),
    ...(model.bringBack ? [t.cloud_bring_back_hint] : []),
  ];

  return (
    <section
      aria-label={CLOUD_LABEL[model.provider]}
      data-cloud-bar={model.provider}
      className="relative z-10 flex shrink-0 flex-col gap-1.5 border-b border-[var(--divider)] bg-[var(--surface-inset)] px-3.5 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
          <CloudGlyph size={14} />
          {CLOUD_LABEL[model.provider]}
        </span>
        <CloudStatusBadge terminalId={terminalId} execution={execution} />
        {handoff && <StatusChip>{formatHandoffStage(handoff.stage)}</StatusChip>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          <CloudAbout lines={about} />
          {extraAction}
          {!hideSessionActions && model.bringToMac && (
            <Button disabled={busy !== null} onClick={bringToMac}>
              {t.cloud_bring_back}
            </Button>
          )}
          {!hideSessionActions && model.openUrl && (
            <Button
              disabled={busy !== null}
              onClick={() => {
                const res = openCloudLiveView(model.openUrl ?? "");
                if (!res.ok) setOutcome(res.error);
              }}
            >
              {t.cloud_open_live_view}
            </Button>
          )}
          {!hideSessionActions && model.openUrl && (
            <Button
              tone="quiet"
              busy={busy === "open"}
              disabled={busy !== null}
              onClick={() => void run("open", () => store.openVendorUrl(model.openUrl ?? ""))}
            >
              {t.cloud_open_web}
            </Button>
          )}
        </span>
      </div>
      {model.followUp && !hideInlineFollowUp && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            queue();
          }}
        >
          <TextInput
            size="sm"
            className="min-w-0 flex-1"
            value={draft}
            aria-label={t.cloud_follow_up_placeholder}
            placeholder={t.cloud_follow_up_placeholder}
            onChange={(e) => setDraft(e.target.value)}
          />
          <Button type="submit" busy={busy === "followUp"} disabled={!draft.trim() || busy !== null}>
            {t.cloud_queue_follow_up}
          </Button>
        </form>
      )}
      {hint && <p className="text-[11px] leading-snug text-[var(--text-secondary)]">{hint}</p>}
      {reason && <p className="text-[11px] leading-snug text-[var(--status-err-ink)]">{reason}</p>}
      {outcome && (
        <p role="alert" className="text-[11px] leading-snug text-[var(--status-err-ink)]">
          {outcome}
        </p>
      )}
    </section>
  );
}

/** What's worth knowing once: shown on hover or focus, over what's under the bar. */
function CloudAbout({ lines }: { lines: string[] }) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span className="inline-flex" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <Button
        tone="quiet"
        aria-label={t.cloud_about}
        aria-describedby={id}
        style={{ width: "var(--control-sm)", padding: 0 }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !open) return;
          e.stopPropagation();
          setOpen(false);
        }}
      >
        <Info size={14} aria-hidden="true" />
      </Button>
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        className="pointer-events-none absolute right-3.5 top-[calc(100%-4px)] z-10 w-[280px] max-w-[calc(100%-28px)] rounded-[var(--radius-ctrl)] border border-[var(--divider-strong)] bg-[var(--surface-card)] px-3 py-2 text-[11.5px] leading-snug text-[var(--text-secondary)] shadow-[var(--shadow-elev-2)]"
      >
        {lines.map((line) => (
          <span key={line} className="block [&+&]:mt-1.5">{line}</span>
        ))}
      </span>
    </span>
  );
}
