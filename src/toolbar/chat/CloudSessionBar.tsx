import { useState } from "react";
import {
  isAllowedVendorCloudUrl,
  type CloudVendor,
  type ExecutionTargetV1,
  type VendorCloudOp,
  type VendorCloudProfile,
} from "../../../shared/execution-target";
import { openBringToMac } from "../../actions/cloudHandoff";
import { CloudStatusBadge } from "../../components/CloudGlyph";
import { Button, StatusChip, TextInput } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { useCloudExecution, useCloudExecutionStore, useCloudHydration } from "../../stores/cloudExecutionStore";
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
export function CloudSessionBar({ terminalId }: { terminalId: string }) {
  useCloudHydration();
  useHandoffHydration();
  const execution = useCloudExecution(terminalId);
  const profiles = useCloudExecutionStore((s) => s.profiles);
  const model = cloudBarModel(execution, profiles);
  // Keyed, so a half-written follow-up never moves to another session.
  return execution && model ? <CloudSessionBarView key={terminalId} terminalId={terminalId} execution={execution} model={model} /> : null;
}

/** The bar itself, from what it may show. */
export function CloudSessionBarView({ terminalId, execution, model }: { terminalId: string; execution: ExecutionTargetV1; model: CloudBarModel }) {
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

  const reason = execution.observation.remoteState === "failed" ? execution.observation.reason : undefined;
  const lines: Array<string | null> = [
    model.awaitingConsent ? t.cloud_claude_consent : null,
    model.provider === "codex" && model.starting ? t.cloud_codex_starting : null,
    model.provider === "codex" ? t.cloud_codex_mac_tools : null,
    model.provider === "antigravity" ? t.cloud_antigravity_note : null,
    model.bringBack ? t.cloud_bring_back_hint : null,
  ];
  const notes = lines.filter((line) => line !== null);

  return (
    <section
      aria-label={CLOUD_LABEL[model.provider]}
      data-cloud-bar={model.provider}
      className="flex shrink-0 flex-col gap-1.5 border-b border-[var(--divider)] bg-[var(--surface-pane)] px-3 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="shrink-0 text-[12px] font-medium text-[var(--text-primary)]">{CLOUD_LABEL[model.provider]}</span>
        <CloudStatusBadge terminalId={terminalId} execution={execution} />
        {handoff && <StatusChip>{formatHandoffStage(handoff.stage)}</StatusChip>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {model.bringToMac && (
            <Button disabled={busy !== null} onClick={bringToMac}>
              {t.cloud_bring_back}
            </Button>
          )}
          {model.openUrl && (
            <Button
              busy={busy === "open"}
              disabled={busy !== null}
              onClick={() => void run("open", () => store.openVendorUrl(model.openUrl ?? ""))}
            >
              {t.cloud_open_web}
            </Button>
          )}
        </span>
      </div>
      {model.followUp && (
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
      {notes.map((note) => (
        <p key={note} className="text-[11px] leading-snug text-[var(--text-muted)]">
          {note}
        </p>
      ))}
      {reason && <p className="text-[11px] leading-snug text-[var(--status-err-ink)]">{reason}</p>}
      {outcome && (
        <p role="alert" className="text-[11px] leading-snug text-[var(--status-err-ink)]">
          {outcome}
        </p>
      )}
    </section>
  );
}
