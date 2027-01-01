import { useId, useState } from "react";
import { ChevronDown, Clock, Crown, Folder, Shield } from "lucide-react";
import { Button, Dropdown, Field, Modal, Segmented, TextInput } from "../components/ui/parts";
import { useCanvasRegistryStore } from "../stores/canvasRegistryStore";
import { useProjectStore } from "../stores/projectStore";
import { agentNameOf, useSchedulesStore } from "../stores/schedulesStore";
import { useLocaleStore } from "../stores/localeStore";
import { agentIcon } from "../toolbar/agentIcons";
import { useScheduleWords } from "./ScheduleDetailPage";
import {
  DEFAULT_SCHEDULE_TIMEOUT_MS,
  defaultTimezone,
  parseCronExpression,
  type ScheduleBoardRule,
  type ScheduleDefinition,
  type SchedulePermissionProfile,
  type ScheduleWorkspaceMode,
} from "../../shared/schedules";

const PRESETS = ["0 9 * * *", "0 9 * * 1-5", "0 */1 * * *", "0 9 * * 1"];
const CUSTOM = "custom";
const presetOf = (cron: string): string => {
  const words = cron.trim().replace(/\s+/g, " ");
  return PRESETS.find((p) => p === (words === "0 * * * *" ? "0 */1 * * *" : words)) ?? CUSTOM;
};

const AGENTS = ["claude", "codex", "antigravity", "manager"];
const MINUTES = [5, 15, 30, 60];
const NO_FOLDER = "";

const PERMISSIONS: SchedulePermissionProfile[] = ["read_only_report", "edit_in_worktree", "full_access"];

/** What's wrong with it. The reasons are written in English, so another language only says that it's wrong. */
function cronProblem(cron: string, wrong: string, detailed: boolean): string | null {
  try {
    parseCronExpression(cron);
    return null;
  } catch (err) {
    return detailed && err instanceof Error ? err.message : wrong;
  }
}

function AgentLogoMark({ cli, size = 16 }: { cli: string; size?: number }) {
  const src = agentIcon(cli);
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className="tc-sched-agent-img"
        draggable={false}
      />
    );
  }
  return (
    <span className="tc-sched-agent-crown" aria-hidden="true">
      <Crown size={Math.max(11, size - 3)} strokeWidth={2} />
    </span>
  );
}

/** A new schedule, or an existing one's settings. Mounted while it's open, so it always starts fresh. */
export function NewScheduleModal({ schedule, folder: startFolder, initial, onClose, onSaved }: { schedule?: ScheduleDefinition; folder?: string | null; /** What a new one starts filled in with. */ initial?: { title: string; prompt: string }; onClose: () => void; onSaved?: (schedule: ScheduleDefinition) => void }) {
  const id = useId();
  const { w, cadence } = useScheduleWords();
  const english = useLocaleStore((s) => s.locale) === "en";
  const activeWorkdesk = useCanvasRegistryStore((s) => s.activeCanvasId);
  // The workdesk it was opened on, even if you switch while it's open.
  const [workdeskId] = useState(schedule?.workdeskId ?? activeWorkdesk);
  const projects = useProjectStore((s) => s.projects);
  const defaultFolder = schedule
    ? (schedule.folder ?? NO_FOLDER)
    : (startFolder ?? projects[0]?.path ?? NO_FOLDER);

  const [title, setTitle] = useState(schedule?.title ?? initial?.title ?? "");
  const [prompt, setPrompt] = useState(schedule?.prompt ?? initial?.prompt ?? "");
  const [cron, setCron] = useState(schedule?.cron ?? PRESETS[0]);
  const [preset, setPreset] = useState(() => presetOf(schedule?.cron ?? PRESETS[0]));
  const [cli, setCli] = useState<string>(schedule?.agent.cli ?? "claude");
  const [folder, setFolder] = useState(defaultFolder);
  const [workspaceMode, setWorkspaceMode] = useState<ScheduleWorkspaceMode>(schedule?.workspaceMode ?? "read_only");
  const [permission, setPermission] = useState<SchedulePermissionProfile>(schedule?.permissionProfile ?? "read_only_report");
  const [boardRule, setBoardRule] = useState<ScheduleBoardRule>(schedule?.boardRule ?? "quiet_unless_findings");
  const [timeoutMs, setTimeoutMs] = useState(schedule?.timeoutMs ?? DEFAULT_SCHEDULE_TIMEOUT_MS);
  const [guardrailsOpen, setGuardrailsOpen] = useState(
    () =>
      !!schedule &&
      (schedule.workspaceMode !== "read_only" ||
        schedule.permissionProfile !== "read_only_report" ||
        schedule.boardRule !== "quiet_unless_findings" ||
        schedule.timeoutMs !== DEFAULT_SCHEDULE_TIMEOUT_MS),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const problem = cronProblem(cron, w.badCron, english);
  const timezone = schedule?.timezone ?? defaultTimezone();
  // A worktree is made from the folder's repository: without one, every run would be skipped.
  const needsFolder = workspaceMode === "worktree" && !folder;
  const ready = !!title.trim() && !!prompt.trim() && !problem && !needsFolder;

  const agentOptions = AGENTS.includes(cli) ? AGENTS : [...AGENTS, cli];
  const folders = [
    { value: NO_FOLDER, label: w.noFolder },
    ...projects.map((p) => ({ value: p.path, label: p.name, detail: p.path })),
    // One that isn't on this workdesk (any more) stays chosen until you change it.
    ...(folder && !projects.some((p) => p.path === folder) ? [{ value: folder, label: folder.split("/").pop() || folder, detail: folder }] : []),
  ];
  const timeouts = [...new Set([...MINUTES.map((m) => m * 60_000), timeoutMs])].sort((a, b) => a - b).map((ms) => ({ value: String(ms), label: ms < 60_000 ? w.timeoutSeconds(Math.round(ms / 1000)) : w.timeoutMinutes(Math.round(ms / 60_000)) }));
  const activeTimeoutLabel = timeoutMs < 60_000 ? w.timeoutSeconds(Math.round(timeoutMs / 1000)) : w.timeoutMinutes(Math.round(timeoutMs / 60_000));
  const guardrailSummary = [
    workspaceMode === "worktree" ? w.gitWorktree : w.readOnly,
    activeTimeoutLabel,
    boardRule === "always_post" ? w.alwaysPost : w.quiet,
  ].join(" · ");

  // Where it works and what it may do have to agree: read-only is read-only in both.
  const chooseWorkspace = (next: ScheduleWorkspaceMode) => {
    setWorkspaceMode(next);
    if (next === "read_only") setPermission("read_only_report");
  };
  const choosePermission = (next: SchedulePermissionProfile) => {
    setPermission(next);
    if (next !== "read_only_report") setWorkspaceMode("worktree");
  };

  const save = async () => {
    if (!ready || saving) return;
    setSaving(true);
    setError(null);
    const fields = {
      title: title.trim(),
      prompt: prompt.trim(),
      cron: cron.trim().replace(/\s+/g, " "),
      timezone,
      folder: folder || null,
      // A model belongs to its agent: another agent starts on its own default.
      agent: schedule && schedule.agent.cli === cli ? schedule.agent : { cli },
      workspaceMode,
      permissionProfile: permission,
      boardRule,
      timeoutMs,
    };
    const store = useSchedulesStore.getState();
    const saved = schedule ? await store.updateSchedule(workdeskId, schedule.id, fields) : await store.createSchedule({ workdeskId, ...fields });
    setSaving(false);
    if (!saved) {
      // Said here, not behind the dialog too.
      setError(useSchedulesStore.getState().error ?? w.notSaved);
      useSchedulesStore.setState({ error: null });
      return;
    }
    onSaved?.(saved);
    onClose();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={schedule ? w.editTitle : w.add}
      busy={saving}
      width="min(620px, 92vw)"
      footer={
        <>
          {error && (
            <p role="alert" className="mr-auto min-w-0 text-[12px] text-[var(--status-err-ink)]">
              {error}
            </p>
          )}
          <Button size="md" tone="quiet" disabled={saving} onClick={onClose}>
            {w.cancel}
          </Button>
          <Button size="md" tone="primary" busy={saving} disabled={!ready} onClick={() => void save()}>
            {schedule ? w.save : w.create}
          </Button>
        </>
      }
    >
      {/* What you type here isn't a shortcut for the canvas behind. */}
      <div className="tc-sched-modal" onKeyDown={(e) => e.key !== "Escape" && e.stopPropagation()}>
        {/* Hero composer card: title + prompt + selected agent logo right beside the prompt */}
        <div className="tc-sched-composer">
          <div className="tc-sched-title-row">
            <span className="tc-sched-title-badge" aria-hidden="true">
              <AgentLogoMark cli={cli} size={18} />
            </span>
            <input
              id={`${id}-title`}
              type="text"
              className="tc-sched-title-input"
              aria-label={w.title}
              value={title}
              maxLength={300}
              placeholder={w.titleExample}
              autoFocus
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <textarea
            id={`${id}-prompt`}
            className="tc-sched-prompt-input"
            aria-label={w.prompt}
            rows={4}
            value={prompt}
            placeholder={w.promptExample}
            onChange={(e) => setPrompt(e.target.value)}
          />

          <div className="tc-sched-composer-foot">
            <div className="tc-sched-agent-strip" role="radiogroup" aria-label={w.agent}>
              {agentOptions.map((value) => {
                const selected = cli === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className="tc-sched-agent-pill"
                    data-selected={selected || undefined}
                    onClick={() => setCli(value)}
                  >
                    <AgentLogoMark cli={value} size={15} />
                    <span>{agentNameOf(value)}</span>
                  </button>
                );
              })}
            </div>

            <div className="tc-sched-folder-pick">
              <Folder size={13} className="tc-sched-folder-icon" aria-hidden="true" />
              <Dropdown label={w.folder} size="sm" value={folder} options={folders} onChange={setFolder} />
            </div>
          </div>
        </div>

        <p className="tc-sched-hint">{w.promptHint}</p>
        {needsFolder && (
          <p role="alert" className="tc-sched-err">
            {w.needsFolder}
          </p>
        )}

        {/* Schedule cadence strip */}
        <div className="tc-sched-section">
          <div className="tc-sched-section-head">
            <span className="tc-sched-label">
              <Clock size={12.5} aria-hidden="true" />
              {w.cadence}
            </span>
            <span className="tc-sched-tz">{timezone}</span>
          </div>

          <div className="tc-sched-presets" role="radiogroup" aria-label={w.cadence}>
            {PRESETS.map((value) => {
              const active = preset === value;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className="tc-sched-preset-pill"
                  data-selected={active || undefined}
                  onClick={() => {
                    setPreset(value);
                    setCron(value);
                  }}
                >
                  {cadence(value)}
                </button>
              );
            })}
            <button
              type="button"
              role="radio"
              aria-checked={preset === CUSTOM}
              className="tc-sched-preset-pill"
              data-selected={preset === CUSTOM || undefined}
              onClick={() => setPreset(CUSTOM)}
            >
              {w.customCron}
            </button>
          </div>

          {preset === CUSTOM && (
            <div className="tc-sched-custom-cron">
              <TextInput
                id={`${id}-cron`}
                aria-label={w.cronLabel}
                className="font-mono"
                value={cron}
                spellCheck={false}
                invalid={!!problem}
                placeholder="0 9 * * *"
                onChange={(e) => {
                  setCron(e.target.value);
                  if (presetOf(e.target.value) !== CUSTOM) setPreset(CUSTOM);
                }}
              />
              {problem ? (
                <p role="alert" className="tc-sched-err">{problem}</p>
              ) : (
                <p className="tc-sched-hint">{cadence(cron)}</p>
              )}
            </div>
          )}
        </div>

        {/* Collapsible guardrails & delivery settings */}
        <div className="tc-sched-guardrails" data-open={guardrailsOpen || undefined}>
          <button
            type="button"
            className="tc-sched-guardrails-toggle"
            aria-expanded={guardrailsOpen}
            onClick={() => setGuardrailsOpen((open) => !open)}
          >
            <span className="tc-sched-guardrails-title">
              <Shield size={13} aria-hidden="true" />
              <span>{w.guardrails}</span>
            </span>
            <span className="tc-sched-guardrails-summary">{guardrailSummary}</span>
            <ChevronDown size={14} className="tc-sched-guardrails-chev" aria-hidden="true" />
          </button>

          {guardrailsOpen && (
            <div className="tc-sched-guardrails-body">
              <Field label={w.workspace} hint={workspaceMode === "worktree" ? w.worktreeHint : w.readOnlyHint}>
                <Segmented
                  as="radio"
                  fill
                  label={w.workspace}
                  value={workspaceMode}
                  options={[
                    { value: "read_only", label: w.readOnly },
                    { value: "worktree", label: w.gitWorktree },
                  ]}
                  onChange={chooseWorkspace}
                />
              </Field>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Field label={w.permissions} hint={w.permissionDetail[permission]}>
                  <Dropdown
                    label={w.permissions}
                    size="md"
                    value={permission}
                    options={PERMISSIONS.map((value) => ({ value, label: w.permission[value], detail: w.permissionDetail[value] }))}
                    onChange={choosePermission}
                  />
                </Field>
                <Field label={w.timeout} hint={w.timeoutHint}>
                  <Dropdown label={w.timeout} size="md" value={String(timeoutMs)} options={timeouts} onChange={(ms) => setTimeoutMs(Number(ms))} />
                </Field>
              </div>
              <Field label={w.board} hint={boardRule === "always_post" ? w.alwaysPostHint : w.quietHint}>
                <Segmented
                  as="radio"
                  fill
                  label={w.boardRule}
                  value={boardRule}
                  options={[
                    { value: "quiet_unless_findings", label: w.quiet },
                    { value: "always_post", label: w.alwaysPost },
                  ]}
                  onChange={setBoardRule}
                />
              </Field>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
