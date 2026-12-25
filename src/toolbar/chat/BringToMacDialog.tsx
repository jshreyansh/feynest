import { useCallback, useEffect, useRef, useState } from "react";
import { isAllowedVendorCloudUrl } from "../../../shared/execution-target";
import type {
  BringToMacMode,
  BringToMacPreflightReport,
  BringToMacResult,
  RemoteBranchCandidate,
} from "../../../shared/handoff-contract";
import { formatFileSize } from "../../../shared/file-tiles";
import { showNewWorktree } from "../../actions/cloudHandoff";
import { openCloudLiveView } from "../../actions/cloudLaunch";
import { CloudGlyph } from "../../components/CloudGlyph";
import { Modal } from "../../components/ui/Modal";
import { Button, Checkbox, Field, SectionHeader, Segmented, StatusChip, TextInput } from "../../components/ui/parts";
import { useT } from "../../i18n/useT";
import { cloudOpensInChat, useCloudExecution, useCloudExecutionStore } from "../../stores/cloudExecutionStore";
import { hasUnconfirmedArtifactOverwrites, useHandoffStore, type HandoffTargetRef } from "../../stores/handoffStore";
import { cloudBarModel } from "./CloudSessionBar";
import { BlockerList, Fact, Note, WarningList } from "./HandoffNotices";

/**
 * Fetches what a Cloud session pushed. It goes into its own worktree unless
 * asked otherwise, and is never merged for you.
 */

export interface BringForm {
  mode: BringToMacMode;
  slugs: string[];
  overwrite: string[];
}

export const INITIAL_BRING_FORM: BringForm = { mode: "isolated_worktree", slugs: [], overwrite: [] };

/** `branch` is what the field says now: a report on another branch doesn't count. */
export function canSubmitBring(report: BringToMacPreflightReport | null, checking: boolean, form: BringForm, branch: string): boolean {
  if (!report?.ok || checking || report.blockers.length > 0) return false;
  if (report.remoteBranch !== branch.trim()) return false;
  if (form.mode === "artifacts_only" && form.slugs.length === 0) return false;
  return !hasUnconfirmedArtifactOverwrites(report.outbox, form.slugs, form.overwrite);
}

/** The branch to offer first: the Cloud's newest work, else the one this chat was sent on, else the only one there is. */
export function branchToOffer(branches: readonly RemoteBranchCandidate[], handoffBranch: string): string {
  const pushed = branches.filter((b) => !b.isDefault);
  return (
    pushed.find((b) => b.continuesHandoff) ??
    pushed.find((b) => b.name === handoffBranch) ??
    (pushed.length === 1 ? pushed[0] : undefined)
  )?.name ?? "";
}

type Work = "bring" | "teleport" | "open" | "cancel" | null;

export interface BringToMacViewProps {
  report: BringToMacPreflightReport | null;
  checking: boolean;
  error: string | null;
  notice: string | null;
  branch: string;
  form: BringForm;
  result: BringToMacResult | null;
  work: Work;
  /** The session's page, when it's one we may open. */
  openUrl: string | null;
  /** Claude can also bring its conversation back, which runs a turn. */
  canBringChat: boolean;
  /** Remote branches discovered from origin so the user can pick in 1 click. */
  remoteBranches?: readonly RemoteBranchCandidate[];
  loadingBranches?: boolean;
  branchesError?: string | null;
  onBranch: (branch: string) => void;
  onSelectBranch?: (branch: string) => void;
  onRefreshBranches?: () => void;
  onForm: (patch: Partial<BringForm>) => void;
  onRecheck: () => void;
  onOpenWeb: () => void;
  onOpenLiveView?: () => void;
  onBringChat: () => void;
  /** Only when this window has a way to stop the vendor's turn. */
  onCancelTurn?: () => void;
}

function branchKindBadge(kind: RemoteBranchCandidate["kind"], isDefault: boolean | undefined, t: ReturnType<typeof useT>): string | null {
  if (kind === "handoff") return t.handoff_bring_badge_handoff;
  if (kind === "claude") return "Claude";
  if (kind === "codex") return "Codex";
  if (isDefault) return t.handoff_bring_badge_default;
  return null;
}

export function BringToMacView(props: BringToMacViewProps) {
  const {
    report,
    checking,
    error,
    notice,
    branch,
    form,
    result,
    work,
    openUrl,
    canBringChat,
    remoteBranches,
    loadingBranches,
    branchesError,
    onBranch,
    onSelectBranch,
    onRefreshBranches,
    onForm,
    onRecheck,
    onOpenWeb,
    onOpenLiveView,
    onBringChat,
    onCancelTurn,
  } = props;
  const t = useT();
  const idle = work === null;
  const [manualOpen, setManualOpen] = useState(false);

  if (result?.ok) return <BroughtBack result={result} />;

  const modes: Record<BringToMacMode, { label: string; note: string }> = {
    isolated_worktree: { label: t.handoff_mode_worktree, note: t.handoff_mode_worktree_note },
    artifacts_only: { label: t.handoff_mode_artifacts, note: t.handoff_mode_artifacts_note },
    keep_branch: { label: t.handoff_mode_branch, note: t.handoff_mode_branch_note },
  };
  const toggle = (list: string[], slug: string, on: boolean) => (on ? [...list, slug] : list.filter((s) => s !== slug));

  const nonDefaultBranches = (remoteBranches ?? []).filter((b) => !b.isDefault);
  const hasDiscoveredBranches = nonDefaultBranches.length > 0;
  const showManualInput = manualOpen || !hasDiscoveredBranches;
  const onSentCopy = nonDefaultBranches.some((b) => b.sentCopy && b.name === branch.trim());

  const pickBranch = (name: string) => {
    if (onSelectBranch) onSelectBranch(name);
    else onBranch(name);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] px-3 py-2">
        <Note>{t.handoff_bring_guide}</Note>
      </div>

      {error && <Note tone="error">{error}</Note>}
      {notice && (
        <p role="status" className="text-[12px] leading-snug text-[var(--text-primary)]">
          {notice}
        </p>
      )}
      {result && result.importedArtifacts.length > 0 && <BroughtBack result={result} />}

      {canBringChat && (
        <section className="grid grid-cols-1 gap-2.5 sm:grid-cols-2" data-handoff-claude-paths="">
          <div className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-ctrl)] border border-[var(--control-border)] bg-[var(--surface-card)] p-3">
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  {t.handoff_bring_chat_option_title}
                </span>
                <StatusChip>Claude</StatusChip>
              </div>
              <Note>{t.cloud_bring_back_hint}</Note>
            </div>
            <div>
              <Button size="sm" tone="primary" busy={work === "teleport"} disabled={!idle} onClick={onBringChat}>
                {t.handoff_bring_chat_action}
              </Button>
            </div>
          </div>
          <div className="flex flex-col justify-between gap-2.5 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] p-3">
            <div className="flex flex-col gap-1">
              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                {t.handoff_bring_code_option_title}
              </span>
              <Note>{t.handoff_bring_code_option_body}</Note>
            </div>
            <span className="text-[11px] font-medium text-[var(--text-muted)]">
              {t.handoff_bring_branches}
            </span>
          </div>
        </section>
      )}

      {(remoteBranches !== undefined || loadingBranches) && (
        <section className="flex flex-col gap-2" data-handoff-branch-picker="">
          <div className="flex items-center justify-between gap-2">
            <SectionHeader
              className="!px-0 !pt-0"
              label={t.handoff_bring_branches}
              count={nonDefaultBranches.length || undefined}
            />
            <div className="flex items-center gap-1.5">
              {hasDiscoveredBranches && (
                <button
                  type="button"
                  className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  onClick={() => setManualOpen((v) => !v)}
                >
                  {t.handoff_bring_other_branch}
                </button>
              )}
              {onRefreshBranches && (
                <Button size="sm" busy={!!loadingBranches} disabled={!idle || !!loadingBranches} onClick={onRefreshBranches}>
                  {t.handoff_bring_branches_refresh}
                </Button>
              )}
            </div>
          </div>

          {loadingBranches && nonDefaultBranches.length === 0 && (
            <Note>{t.handoff_bring_branches_loading}</Note>
          )}

          {!loadingBranches && branchesError && nonDefaultBranches.length === 0 && (
            <div className="flex flex-col gap-1 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] p-3">
              <p className="text-[12px] font-medium text-[var(--text-primary)]">{branchesError}</p>
              <Note>{t.handoff_push_no_remote}</Note>
            </div>
          )}

          {!loadingBranches && !branchesError && nonDefaultBranches.length === 0 && (
            <div className="flex flex-col gap-2 rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-inset)] p-3">
              <p className="text-[12.5px] font-medium text-[var(--text-primary)]">
                {t.handoff_bring_branches_empty_title}
              </p>
              <Note>{t.handoff_bring_branches_empty_body}</Note>
              {(openUrl || onRefreshBranches) && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {openUrl && (
                    <Button
                      size="sm"
                      disabled={!idle}
                      onClick={onOpenLiveView ?? onOpenWeb}
                    >
                      {onOpenLiveView ? t.cloud_open_live_view : t.cloud_open_web}
                    </Button>
                  )}
                  {onRefreshBranches && (
                    <Button size="sm" disabled={!idle} onClick={onRefreshBranches}>
                      {t.handoff_bring_branches_refresh}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {hasDiscoveredBranches && (
            <div className="flex max-h-44 flex-col gap-1.5 overflow-y-auto" role="radiogroup" aria-label={t.handoff_bring_branches}>
              {nonDefaultBranches.map((item) => {
                const selected = branch.trim() === item.name;
                const badge = branchKindBadge(item.kind, item.isDefault, t);
                return (
                  <button
                    key={item.name}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!idle}
                    onClick={() => pickBranch(item.name)}
                    className={`flex w-full items-start justify-between gap-3 rounded-[var(--radius-ctrl)] border px-3 py-2 text-left transition-colors ${
                      selected
                        ? "border-[var(--control-border)] bg-[var(--surface-inset)]"
                        : "border-[var(--divider)] bg-[var(--surface-card)] hover:border-[var(--control-border)]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="tc-mono truncate text-[12px] font-medium text-[var(--text-primary)]">
                          {item.name}
                        </span>
                        {badge && <StatusChip>{badge}</StatusChip>}
                        {item.continuesHandoff && <StatusChip tone="ok">{t.handoff_bring_badge_new}</StatusChip>}
                      </div>
                      {(item.subject || item.aheadCount !== undefined) && (
                        <p className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                          {[
                            item.subject,
                            item.aheadCount !== undefined && item.aheadCount > 0 ? `+${item.aheadCount}` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      )}
                    </div>
                    <span className="tc-mono shrink-0 text-[11px] text-[var(--text-muted)]">
                      {item.commitOid.slice(0, 7)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {onSentCopy && <Note tone="plain">{t.handoff_bring_sent_copy}</Note>}
        </section>
      )}

      {showManualInput && (
        <Field label={t.handoff_pushed_branch} htmlFor="handoff-pushed-branch" hint={hasDiscoveredBranches ? t.handoff_pushed_branch_hint : t.handoff_branch_needed}>
          <div className="flex gap-1.5">
            <TextInput
              id="handoff-pushed-branch"
              className="min-w-0 flex-1"
              value={branch}
              disabled={!idle}
              onChange={(e) => onBranch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && branch.trim() && idle) onRecheck();
              }}
            />
            <Button busy={checking} disabled={!idle || !branch.trim()} onClick={onRecheck}>
              {t.handoff_check_branch}
            </Button>
          </div>
        </Field>
      )}

      {!report && checking && <Note>{t.handoff_checking}</Note>}

      {report && (
        <>
          <BlockerList blockers={report.blockers} />
          <section className="rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] p-3">
            <SectionHeader className="!px-0 !pt-0" label={t.handoff_pushed} />
            <dl className="mt-1">
              <Fact label={t.handoff_branch}>
                <span className="tc-mono">{report.remoteBranch ?? t.handoff_nothing_pushed}</span>
              </Fact>
              {report.commitOid && (
                <Fact label={t.handoff_commit}>
                  <span className="tc-mono">{report.commitOid.slice(0, 12)}</span>
                </Fact>
              )}
              <Fact label={t.handoff_compared}>{t.handoff_ahead_behind(report.aheadCount, report.behindCount)}</Fact>
              <Fact label={t.handoff_last_pushed}>
                {report.lastPushedAt === null ? t.handoff_unknown : new Date(report.lastPushedAt).toLocaleString()}
              </Fact>
            </dl>
          </section>

          <section className="flex flex-col gap-2">
            <SectionHeader className="!px-0 !pt-0" label={t.handoff_mode} />
            <Segmented
              as="radio"
              fill
              label={t.handoff_mode}
              value={form.mode}
              onChange={(mode) => onForm({ mode })}
              options={(Object.keys(modes) as BringToMacMode[]).map((value) => ({ value, label: modes[value].label }))}
            />
            <Note>{modes[form.mode].note}</Note>
          </section>

          <section className="flex flex-col gap-2">
            <SectionHeader className="!px-0 !pt-0" label={t.handoff_artifacts} count={report.outbox.length || undefined} />
            {report.outbox.length === 0 && <Note>{t.handoff_no_artifacts}</Note>}
            {report.outbox.map((item) => {
              const picked = form.slugs.includes(item.slug);
              return (
                <div key={item.slug} className="flex flex-col gap-1.5" data-outbox={item.slug}>
                  <Checkbox
                    checked={picked}
                    disabled={!idle}
                    onChange={(on) =>
                      onForm({
                        slugs: toggle(form.slugs, item.slug, on),
                        // Agreeing to replace is for this pick only.
                        ...(on ? {} : { overwrite: toggle(form.overwrite, item.slug, false) }),
                      })
                    }
                    label={item.title ?? item.slug}
                    description={`${item.title ? `${item.slug} · ` : ""}${t.handoff_files(item.fileCount)} · ${formatFileSize(item.totalBytes)}`}
                  />
                  {item.existsLocally && picked && (
                    <Checkbox
                      className="ml-6"
                      checked={form.overwrite.includes(item.slug)}
                      disabled={!idle}
                      onChange={(on) => onForm({ overwrite: toggle(form.overwrite, item.slug, on) })}
                      label={t.handoff_overwrite}
                      description={t.handoff_overwrite_note(item.slug)}
                    />
                  )}
                </div>
              );
            })}
          </section>

          <section className="flex flex-col items-start gap-2" data-handoff-turn="">
            <SectionHeader className="!px-0 !pt-0" label={t.handoff_turn} />
            <Note>{report.canCancelRemoteTurn ? t.handoff_turn_can_stop : t.handoff_turn_cannot_stop}</Note>
            <div className="flex flex-wrap gap-1.5">
              {report.canCancelRemoteTurn && onCancelTurn && (
                <Button size="sm" data-cancel-remote="" busy={work === "cancel"} disabled={!idle} onClick={onCancelTurn}>
                  {t.handoff_stop_turn}
                </Button>
              )}
              {openUrl && (
                <Button size="sm" busy={work === "open"} disabled={!idle} onClick={onOpenWeb}>
                  {report.canCancelRemoteTurn ? t.cloud_open_web : t.handoff_open_web_to_stop}
                </Button>
              )}
            </div>
          </section>

          <WarningList warnings={report.warnings} />
        </>
      )}
    </div>
  );
}

function BroughtBack({ result }: { result: BringToMacResult }) {
  const t = useT();
  return (
    <div role="status" className="flex flex-col gap-3">
      {result.ok && <Note tone="plain">{t.handoff_brought}</Note>}
      <dl className="rounded-[var(--radius-ctrl)] border border-[var(--divider)] bg-[var(--surface-card)] p-3">
        {result.worktreePath && (
          <Fact label={t.handoff_worktree_path}>
            <span className="tc-mono break-all">{result.worktreePath}</span>
          </Fact>
        )}
        {result.branch && <Fact label={t.handoff_branch}><span className="tc-mono">{result.branch}</span></Fact>}
        {result.importedArtifacts.map((item) => (
          <Fact key={item.slug} label={t.handoff_artifact}>
            <span className="tc-mono break-all">{item.artifactDir}</span>
          </Fact>
        ))}
      </dl>
      {result.warning && <Note>{result.warning}</Note>}
      {result.ok && <Note>{t.handoff_not_merged}</Note>}
    </div>
  );
}

export function BringToMacFooter({ done, canSubmit, work, mode, onSubmit, onClose }: {
  done: boolean;
  canSubmit: boolean;
  work: Work;
  mode: BringToMacMode;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const t = useT();
  if (done) return <Button tone="primary" onClick={onClose}>{t.handoff_close}</Button>;
  return (
    <>
      <Button disabled={work !== null} onClick={onClose}>{t.handoff_cancel}</Button>
      <Button tone="primary" busy={work === "bring"} disabled={!canSubmit || work !== null} onClick={onSubmit}>
        {mode === "artifacts_only" ? t.handoff_import_artifacts : t.handoff_pull}
      </Button>
    </>
  );
}

export function BringToMacDialog({ target, onClose }: { target: HandoffTargetRef; onClose: () => void }) {
  const t = useT();
  const { terminalId, provider, cwd } = target;
  const execution = useCloudExecution(terminalId);
  const profiles = useCloudExecutionStore((s) => s.profiles);
  const location = execution?.location.kind === "vendor_cloud" ? execution.location : null;
  const [branch, setBranch] = useState("");
  const [report, setReport] = useState<BringToMacPreflightReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [remoteBranches, setRemoteBranches] = useState<RemoteBranchCandidate[]>([]);
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [branchesError, setBranchesError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<BringForm>(INITIAL_BRING_FORM);
  const [result, setResult] = useState<BringToMacResult | null>(null);
  const [work, setWork] = useState<Work>(null);
  const latestCheck = useRef(0);
  const latestBranches = useRef(0);
  /** Set once the person picks or types a branch: from then on it's never changed for them. */
  const chosen = useRef(false);
  const handoffBranch = useRef(location?.handoffBranch ?? "").current;

  const check = useCallback(async (remoteBranch: string) => {
    if (!remoteBranch) return;
    const mine = ++latestCheck.current;
    setChecking(true);
    setError(null);
    const checked = await useHandoffStore.getState().preflightBringToMac({
      terminalId,
      cwd,
      remoteBranch,
    });
    // The dialog closed, or a newer check began, while this was running.
    if (mine !== latestCheck.current) return;
    setChecking(false);
    if (!checked.ok) {
      setReport(null);
      setError(checked.error);
      return;
    }
    setReport(checked.report);
    // What's there may have changed, so each replacement is agreed to again.
    const there = new Set(checked.report.outbox.map((item) => item.slug));
    setForm((f) => ({ ...f, slugs: f.slugs.filter((slug) => there.has(slug)), overwrite: [] }));
  }, [terminalId, cwd]);

  const loadBranches = useCallback(async () => {
    const mine = ++latestBranches.current;
    setLoadingBranches(true);
    setBranchesError(null);
    const listed = await useHandoffStore.getState().listRemoteBranches({ terminalId, cwd });
    if (mine !== latestBranches.current) return;
    setLoadingBranches(false);
    if (!listed.ok) {
      setRemoteBranches([]);
      setBranchesError(listed.error ?? null);
    } else {
      setRemoteBranches(listed.branches);
    }
    if (chosen.current) return;
    const offered = listed.ok ? branchToOffer(listed.branches, handoffBranch) : handoffBranch;
    if (!offered) return;
    setBranch(offered);
    void check(offered);
  }, [terminalId, cwd, check, handoffBranch]);

  // Listed before one is offered: the branch it was sent on isn't where the Cloud's work is.
  useEffect(() => {
    void loadBranches();
    return () => {
      latestCheck.current++;
      latestBranches.current++;
    };
  }, [loadBranches]);

  const run = async (kind: NonNullable<Work>, job: () => Promise<{ ok: boolean; error?: string }>, done?: string) => {
    if (work) return;
    setWork(kind);
    setError(null);
    setNotice(null);
    try {
      const outcome = await job();
      if (!outcome.ok) setError(outcome.error ?? t.cloud_action_failed);
      else if (done) setNotice(done);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWork(null);
    }
  };

  const canSubmit = canSubmitBring(report, checking, form, branch);
  const submit = () =>
    void run("bring", async () => {
      if (!canSubmit || !report) return { ok: false };
      const outcome = await useHandoffStore.getState().executeBringToMac({
        terminalId,
        cwd,
        mode: form.mode,
        // The commit that was checked, not whatever is newest by now.
        ...(report.remoteBranch ? { remoteBranch: report.remoteBranch } : {}),
        ...(report.commitOid ? { commitOid: report.commitOid } : {}),
        importOutboxSlugs: form.slugs,
        overwriteExistingArtifacts: form.overwrite,
      });
      setResult(outcome);
      if (outcome.worktreePath) await showNewWorktree(terminalId);
      return outcome;
    });

  const openUrl = location?.cloudUrl && isAllowedVendorCloudUrl(location.cloudUrl) ? location.cloudUrl : null;
  const store = useCloudExecutionStore.getState();

  return (
    <Modal
      open
      onClose={onClose}
      busy={work === "bring" || work === "teleport"}
      width="min(620px, 92vw)"
      title={
        <span className="inline-flex items-center gap-2">
          <CloudGlyph size={14} />
          {t.cloud_bring_back}
        </span>
      }
      ariaLabel={`${t.cloud_bring_back}: ${target.title}`}
      subtitle={t.handoff_bring_subtitle}
      footer={
        <BringToMacFooter
          done={result?.ok === true}
          canSubmit={canSubmit}
          work={work}
          mode={form.mode}
          onSubmit={submit}
          onClose={onClose}
        />
      }
    >
      <BringToMacView
        report={report}
        checking={checking}
        error={error}
        notice={notice}
        branch={branch}
        form={form}
        result={result}
        work={work}
        openUrl={openUrl}
        canBringChat={cloudBarModel(execution, profiles)?.bringBack === true}
        remoteBranches={remoteBranches}
        loadingBranches={loadingBranches}
        branchesError={branchesError}
        onBranch={(typed) => {
          chosen.current = true;
          setBranch(typed);
        }}
        onSelectBranch={(selected) => {
          chosen.current = true;
          setBranch(selected);
          void check(selected);
        }}
        onRefreshBranches={() => void loadBranches()}
        onForm={(patch) => setForm((f) => ({ ...f, ...patch }))}
        onRecheck={() => void check(branch.trim())}
        onOpenWeb={() => void run("open", () => store.openVendorUrl(openUrl ?? ""))}
        onOpenLiveView={
          openUrl
            ? () => {
                openCloudLiveView(openUrl);
                onClose();
              }
            : undefined
        }
        onBringChat={() =>
          void run("teleport", async () => {
            const outcome = await store.teleportClaude(terminalId, cwd);
            if (outcome.ok) setNotice(outcome.warning ?? t.cloud_brought_back);
            return outcome;
          })
        }
        // Only a chat has a stop we can send; the others are stopped where they run.
        onCancelTurn={
          cloudOpensInChat(provider)
            ? () =>
                void run(
                  "cancel",
                  async () => {
                    await window.feynest.chat.interrupt(terminalId);
                    return { ok: true };
                  },
                  t.handoff_stop_sent,
                )
            : undefined
        }
      />
    </Modal>
  );
}
