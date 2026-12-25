import { useCallback, useEffect, useRef, useState } from "react";
import type { CloudVendor } from "../../../shared/execution-target";
import type {
  HandoffBlocker,
  HandoffPreflightReport,
  HandoffRecordV1,
  MoveToCloudRequest,
} from "../../../shared/handoff-contract";
import { capsuleFor, moveToCloud, openCloudSession, showCloudSession, type CapsuleDraft, type MoveOutcome } from "../../actions/cloudHandoff";
import { CloudGlyph } from "../../components/CloudGlyph";
import { Modal } from "../../components/ui/Modal";
import { Button, Checkbox, Field, SectionHeader, StatusChip, TextArea, TextInput } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { canRollBack, formatHandoffStage, useActiveHandoff, useHandoffStore, type HandoffTargetRef } from "../../stores/handoffStore";
import { CLOUD_LABEL } from "./CloudSessionBar";
import { BlockerList, Fact, FileOptIn, Note, WarningList } from "./HandoffNotices";

/**
 * Sends a chat's code and a summary to its vendor's Cloud. The chat it came
 * from, its folder and its branch stay as they are.
 */

export interface MoveForm extends CapsuleDraft {
  /** Null until the person picks: then it follows what the check found. */
  pushRemote: boolean | null;
  useLocalBundle: boolean;
  untracked: string[];
  binary: string[];
}

export type MovePhase =
  | { kind: "form" }
  | { kind: "moving" }
  | Extract<MoveOutcome, { kind: "opened" | "not_opened" | "rolled_back" }>;

/** Pushing starts ticked when there's somewhere to push, but never to a public repository. */
export function pushesBranch(form: MoveForm, report: HandoffPreflightReport | null): boolean {
  return form.pushRemote ?? (!!report?.remoteName && report.isPublicRemote !== true);
}

export function canSubmitMove(opts: {
  report: HandoffPreflightReport | null;
  checking: boolean;
  form: MoveForm;
  blockers: readonly HandoffBlocker[];
  phase: MovePhase;
}): boolean {
  const { report, checking, form, blockers, phase } = opts;
  const ready = phase.kind === "form" || phase.kind === "rolled_back";
  return ready && !checking && !!report?.ok && blockers.length === 0 && !!form.goal.trim() && !!form.summary.trim();
}

export interface MoveToCloudViewProps {
  provider: CloudVendor;
  report: HandoffPreflightReport | null;
  checking: boolean;
  error: string | null;
  blockers: readonly HandoffBlocker[];
  form: MoveForm;
  phase: MovePhase;
  /** The handoff under way, once main has said there is one. */
  record: HandoffRecordV1 | null;
  onForm: (patch: Partial<MoveForm>) => void;
  onRecheck: () => void;
}

export function MoveToCloudView({ provider, report, checking, error, blockers, form, phase, record, onForm, onRecheck }: MoveToCloudViewProps) {
  const t = useT();
  const cloud = CLOUD_LABEL[provider];

  if (phase.kind === "opened") {
    return (
      <div role="status" className="flex flex-col gap-2">
        <Note tone="plain">{t.handoff_opened(cloud)}</Note>
        {phase.promptWaiting && <Note>{t.handoff_prompt_waiting}</Note>}
        <Note>{t.handoff_paused}</Note>
      </div>
    );
  }
  if (phase.kind === "not_opened") {
    return (
      <div className="flex flex-col gap-2">
        <Note tone="error">{t.handoff_not_opened(phase.error)}</Note>
        {error && <Note tone="error">{error}</Note>}
        <Note>{t.handoff_not_opened_next}</Note>
        <dl>
          {phase.record.remoteBranch && <Fact label={t.handoff_branch}>{phase.record.remoteBranch}</Fact>}
          {phase.record.snapshotCommitOid && <Fact label={t.handoff_commit}>{phase.record.snapshotCommitOid.slice(0, 12)}</Fact>}
        </dl>
      </div>
    );
  }
  if (phase.kind === "moving" || (phase.kind === "form" && record)) {
    return (
      <div role="status" className="flex flex-col items-start gap-2">
        <StatusChip>{record ? formatHandoffStage(record.stage) : t.handoff_starting}</StatusChip>
        <Note>{phase.kind === "moving" ? t.handoff_moving_note : t.handoff_paused}</Note>
        {error && <Note tone="error">{error}</Note>}
      </div>
    );
  }

  const push = pushesBranch(form, report);
  return (
    <div className="flex flex-col gap-4">
      {phase.kind === "rolled_back" && <Note tone="plain">{t.handoff_rolled_back}</Note>}
      <Note>{t.handoff_pauses}</Note>
      {error && <Note tone="error">{error}</Note>}
      <BlockerList blockers={blockers} />
      {!report && checking && <Note>{t.handoff_checking}</Note>}
      {report && (
        <section>
          <SectionHeader className="!px-0 !pt-0" label={t.handoff_snapshot} />
          <dl>
            <Fact label={t.handoff_branch}>{report.branch ?? t.handoff_no_branch}</Fact>
            <Fact label={t.handoff_staged}>{t.handoff_files(report.stagedFiles.length)}</Fact>
            <Fact label={t.handoff_modified}>{t.handoff_files(report.trackedModified.length)}</Fact>
            {report.remoteUrl && <Fact label={t.handoff_remote}>{report.remoteUrl}</Fact>}
          </dl>
        </section>
      )}
      {(blockers.length > 0 || error) && (
        <div>
          <Button busy={checking} onClick={onRecheck}>
            {t.handoff_check_again}
          </Button>
        </div>
      )}
      {report && (
        <>
          <FileOptIn
            label={t.handoff_untracked}
            note={t.handoff_untracked_note}
            files={report.untrackedFiles}
            allowed={form.untracked}
            onChange={(untracked) => onForm({ untracked })}
          />
          <FileOptIn
            label={t.handoff_binary}
            note={t.handoff_binary_note}
            files={report.binaryFiles}
            allowed={form.binary}
            onChange={(binary) => onForm({ binary })}
          />
          <WarningList warnings={report.warnings} />
        </>
      )}
      <section className="flex flex-col gap-3">
        <SectionHeader className="!px-0 !pt-0" label={t.handoff_capsule} />
        <Field label={t.handoff_goal} htmlFor="handoff-goal" hint={form.goal.trim() ? undefined : t.handoff_goal_needed}>
          <TextInput id="handoff-goal" value={form.goal} onChange={(e) => onForm({ goal: e.target.value })} />
        </Field>
        <Field label={t.handoff_summary} htmlFor="handoff-summary" hint={form.summary.trim() ? t.handoff_summary_hint : t.handoff_summary_needed}>
          <TextArea id="handoff-summary" rows={5} value={form.summary} onChange={(e) => onForm({ summary: e.target.value })} />
        </Field>
        <Field label={t.handoff_next_step} htmlFor="handoff-next">
          <TextInput id="handoff-next" value={form.nextStep} onChange={(e) => onForm({ nextStep: e.target.value })} />
        </Field>
      </section>
      <section className="flex flex-col gap-2.5">
        <SectionHeader className="!px-0 !pt-0" label={t.handoff_code_travel} />
        <Checkbox
          checked={push}
          disabled={!report?.remoteName}
          onChange={(pushRemote) => onForm({ pushRemote })}
          label={t.handoff_push}
          description={report && !report.remoteName ? t.handoff_push_no_remote : t.handoff_push_note}
        />
        {provider === "claude" && (
          <Checkbox
            checked={form.useLocalBundle}
            onChange={(useLocalBundle) => onForm({ useLocalBundle })}
            label={t.handoff_bundle}
            description={t.handoff_bundle_note}
          />
        )}
        {report && !push && !form.useLocalBundle && <Note tone="plain">{t.handoff_code_stays}</Note>}
      </section>
    </div>
  );
}

export interface MoveToCloudFooterProps {
  phase: MovePhase;
  record: HandoffRecordV1 | null;
  canSubmit: boolean;
  rollingBack: boolean;
  onSubmit: () => void;
  onRollBack: () => void;
  onRetryOpen: () => void;
  onShow: () => void;
  onClose: () => void;
}

export function MoveToCloudFooter({ phase, record, canSubmit, rollingBack, onSubmit, onRollBack, onRetryOpen, onShow, onClose }: MoveToCloudFooterProps) {
  const t = useT();
  if (phase.kind === "opened") {
    return (
      <>
        <Button onClick={onClose}>{t.handoff_close}</Button>
        <Button tone="primary" onClick={onShow}>{t.handoff_show_session}</Button>
      </>
    );
  }
  if (phase.kind === "not_opened") {
    return (
      <>
        <Button onClick={onClose}>{t.handoff_close}</Button>
        {canRollBack(record) && (
          <Button busy={rollingBack} disabled={rollingBack} onClick={onRollBack}>{t.handoff_roll_back}</Button>
        )}
        <Button tone="primary" disabled={rollingBack} onClick={onRetryOpen}>{t.handoff_open_session}</Button>
      </>
    );
  }
  if (phase.kind === "moving" || (phase.kind === "form" && record)) {
    return canRollBack(record) ? (
      <Button busy={rollingBack} disabled={rollingBack} onClick={onRollBack}>{t.handoff_roll_back}</Button>
    ) : null;
  }
  return (
    <>
      <Button onClick={onClose}>{t.handoff_cancel}</Button>
      <Button tone="primary" disabled={!canSubmit} onClick={onSubmit}>{t.handoff_move}</Button>
    </>
  );
}

export function MoveToCloudDialog({ target, onClose }: { target: HandoffTargetRef; onClose: () => void }) {
  const t = useT();
  const { terminalId, provider, cwd } = target;
  const [form, setForm] = useState<MoveForm>(() => ({
    ...capsuleFor(terminalId),
    pushRemote: null,
    useLocalBundle: false,
    untracked: [],
    binary: [],
  }));
  const [report, setReport] = useState<HandoffPreflightReport | null>(null);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** What main refused when the move began; a new check or an edit clears it. */
  const [refused, setRefused] = useState<HandoffBlocker[]>([]);
  const [phase, setPhase] = useState<MovePhase>({ kind: "form" });
  const [rollingBack, setRollingBack] = useState(false);
  const record = useActiveHandoff(terminalId);
  const sent = useRef<MoveToCloudRequest | null>(null);
  const rolledBack = useRef(false);
  const latestCheck = useRef(0);
  const { untracked, binary } = form;

  const check = useCallback(async () => {
    const mine = ++latestCheck.current;
    setChecking(true);
    setError(null);
    setRefused([]);
    const result = await useHandoffStore.getState().preflightMoveToCloud({
      terminalId,
      cwd,
      provider,
      untrackedAllow: untracked,
      binaryAllow: binary,
    });
    // The choices changed, or the dialog closed, while this was running.
    if (mine !== latestCheck.current) return;
    setChecking(false);
    if (result.ok) setReport(result.report);
    else {
      setReport(null);
      setError(result.error);
    }
  }, [terminalId, cwd, provider, untracked, binary]);

  useEffect(() => {
    void check();
    return () => {
      latestCheck.current++;
    };
  }, [check]);

  const blockers = [...(report?.blockers ?? []), ...refused];
  const canSubmit = canSubmitMove({ report, checking, form, blockers, phase });
  const moving = phase.kind === "moving";

  const settle = (outcome: MoveOutcome) => {
    if (outcome.kind === "refused") {
      setPhase({ kind: "form" });
      setRefused(outcome.blockers);
      setError(outcome.error ?? (outcome.blockers.length === 0 ? t.cloud_action_failed : null));
    } else {
      setPhase(outcome);
    }
  };

  const submit = async () => {
    if (!canSubmit) return;
    const request: MoveToCloudRequest = {
      terminalId,
      cwd,
      provider,
      goal: form.goal.trim(),
      summary: form.summary.trim(),
      ...(form.nextStep.trim() ? { nextStep: form.nextStep.trim() } : {}),
      untrackedAllow: untracked,
      binaryAllow: binary,
      pushRemote: pushesBranch(form, report),
      ...(provider === "claude" && form.useLocalBundle ? { useLocalBundle: true } : {}),
    };
    sent.current = request;
    rolledBack.current = false;
    setError(null);
    setPhase({ kind: "moving" });
    settle(await moveToCloud(request, () => rolledBack.current));
  };

  const rollBack = async () => {
    if (!canRollBack(record) || rollingBack) return;
    setRollingBack(true);
    setError(null);
    const result = await useHandoffStore.getState().rollbackHandoff(record.handoffId);
    setRollingBack(false);
    if (result.ok) {
      rolledBack.current = true;
      setPhase({ kind: "rolled_back" });
    } else setError(result.error ?? t.cloud_action_failed);
  };

  const retryOpen = async () => {
    if (phase.kind !== "not_opened" || !sent.current) return;
    const { record: committed } = phase;
    setPhase({ kind: "moving" });
    const opened = await openCloudSession(sent.current, committed);
    settle(
      opened.ok
        ? { kind: "opened", terminalId: opened.terminalId, promptWaiting: opened.promptWaiting }
        : { kind: "not_opened", record: committed, error: opened.error },
    );
  };

  return (
    <Modal
      open
      onClose={onClose}
      busy={moving}
      width="min(600px, 92vw)"
      title={
        <span className="inline-flex items-center gap-2">
          <CloudGlyph size={14} />
          {t.handoff_move}
        </span>
      }
      ariaLabel={`${t.handoff_move}: ${target.title}`}
      subtitle={t.handoff_honest}
      footer={
        <MoveToCloudFooter
          phase={phase}
          record={record}
          canSubmit={canSubmit}
          rollingBack={rollingBack}
          onSubmit={() => void submit()}
          onRollBack={() => void rollBack()}
          onRetryOpen={() => void retryOpen()}
          onShow={() => {
            if (phase.kind === "opened") showCloudSession(phase.terminalId);
            onClose();
          }}
          onClose={onClose}
        />
      }
    >
      <MoveToCloudView
        provider={provider}
        report={report}
        checking={checking}
        error={error}
        blockers={blockers}
        form={form}
        phase={phase}
        record={record}
        onForm={(patch) => {
          setRefused([]);
          setForm((f) => ({ ...f, ...patch }));
        }}
        onRecheck={() => void check()}
      />
    </Modal>
  );
}
