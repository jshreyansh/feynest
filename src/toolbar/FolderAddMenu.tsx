import { useEffect, useMemo, useRef, useState } from "react";
import { Settings2 } from "lucide-react";
import { useT } from "../i18n/useT";
import type { ProjectData } from "../types";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import type { HarnessProfile } from "../../shared/harness-profiles";
import { AgentOption, NewAgentTiles, PickerHeading, PickerPopover } from "../agents/AgentPicker";
import { CloudLaunchPanel, LaunchTargetPicker, type LaunchTarget } from "../agents/AgentLaunchOptions";
import { addCloudTerminal } from "../actions/dockActions";
import type { CloudVendor } from "../../shared/execution-target";
import type { CloudLaunchInput } from "../stores/cloudExecutionStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { CLOUD_LABEL } from "./chat/CloudSessionBar";
import { useNotificationStore } from "../stores/notificationStore";
import { DockIcon, dockEntry, startWorker, type DockEntry, type WorkerFolder } from "./dockEntries";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import {
  createWorktreeWithLifecycle,
  resolveDefaultAgentLaunch,
} from "../actions/folderLifecycle";

/**
 * A folder's +: start things where they belong. Respects the folder's
 * Step B defaults (Default Agent/Profile, Local vs Worktree mode, Base branch)
 * and runs the full worktree lifecycle (.env copy + blocking setup + agent launch).
 */
export function FolderAddMenu({
  project,
  git,
  buttonClassName = "right-1",
}: {
  project: ProjectData;
  git: boolean;
  buttonClassName?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<LaunchTarget>("local");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const branchInputRef = useRef<HTMLInputElement>(null);

  const loadFolderConfig = useFolderConfigStore((s) => s.load);
  const folderConfig = useFolderConfigStore((s) => s.getCached(project.path));
  const openFolderSettings = useFolderConfigStore((s) => s.openModal);
  const profiles = useHarnessProfilesStore((s) => s.profiles);
  const customAgents = useCustomAgentsStore((s) => s.agents);

  const primary = project.worktrees.find((w) => w.isPrimary) ?? project.worktrees[0];
  const where: WorkerFolder | null = primary
    ? { projectId: project.id, worktreeId: primary.id, label: project.name }
    : null;

  useEffect(() => {
    if (!open) return;
    let active = true;
    void loadFolderConfig(project.path).then((cfg) => {
      if (!active || !cfg) return;
      if (git && cfg.workspaceMode === "worktree") {
        // Unless something else was picked while it loaded.
        setMode((now) => (now === "local" ? "worktree" : now));
      }
    });
    return () => {
      active = false;
    };
  }, [open, project.path, git, loadFolderConfig]);

  const defaultLaunch = useMemo(
    () => resolveDefaultAgentLaunch(folderConfig?.defaultAgent ?? null),
    // Re-resolve when profiles or custom agents finish loading
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [folderConfig?.defaultAgent, profiles, customAgents],
  );

  const close = () => {
    setOpen(false);
    setMode(git && folderConfig?.workspaceMode === "worktree" ? "worktree" : "local");
    setBranch("");
  };

  const launchPicked = async (
    entry: DockEntry,
    profile?: HarnessProfile,
    customAgent?: CustomAgentRecord,
  ) => {
    if (!where || busy) return;
    if (git && mode === "worktree") {
      const name = branch.trim();
      if (!name) {
        branchInputRef.current?.focus();
        return;
      }
      setBusy(true);
      try {
        const res = await createWorktreeWithLifecycle({
          project,
          branch: name,
          launchAgent: { entry, profile, customAgent },
          autoLaunchDefaultIfUnset: false,
        });
        if (res.ok) close();
      } finally {
        setBusy(false);
      }
      return;
    }
    close();
    startWorker(entry, where, profile, customAgent);
  };

  const launchCloud = (provider: CloudVendor, input: CloudLaunchInput) => {
    if (!where) return;
    close();
    void addCloudTerminal(provider, where, { input }).then((id) => {
      if (!id) return;
      useNotificationStore.getState().notify("info", t.worker_started(CLOUD_LABEL[provider], where.label));
      const view = useWorkdeskViewStore.getState();
      if (view.mode === "grid") view.setOpenNode({ kind: "terminal", id });
    });
  };

  const createWorktreeOnly = async () => {
    const name = branch.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      const res = await createWorktreeWithLifecycle({
        project,
        branch: name,
        autoLaunchDefaultIfUnset: true,
      });
      if (res.ok) close();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`tc-sq-sm absolute ${buttonClassName} top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center text-[var(--text-muted)] transition-opacity duration-quick hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 ${open ? "bg-[var(--surface-hover)] opacity-100" : "opacity-55 group-hover:opacity-100"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t.nav_folder_add(project.name)}
        aria-label={t.nav_folder_add(project.name)}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
          <path d="M8 3v10M3 8h10" />
        </svg>
      </button>
      {open && where && buttonRef.current && (
        <PickerPopover
          anchor={buttonRef.current}
          role={mode === "local" ? "menu" : "dialog"}
          label={t.nav_folder_add(project.name)}
          width={344}
          onClose={(refocus) => {
            close();
            if (refocus) buttonRef.current?.focus();
          }}
        >
          <PickerHeading
            trailing={
              <button
                type="button"
                title="Folder settings"
                onClick={() => {
                  close();
                  openFolderSettings({
                    folderPath: project.path,
                    projectName: project.name,
                    isGit: git,
                  });
                }}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-normal normal-case tracking-normal text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <Settings2 size={11} /> Settings
              </button>
            }
          >
            {t.nav_start_in(project.name)}
          </PickerHeading>

          {/* Where it runs. A worktree needs a git repo; Cloud doesn't. */}
          <div className="px-1.5 pb-2">
            <LaunchTargetPicker
              value={mode}
              worktree={git}
              localLabel={git && primary?.name ? `${t.cloud_local} (${primary.name})` : undefined}
              onChange={(next) => {
                setMode(next);
                if (next === "worktree") requestAnimationFrame(() => branchInputRef.current?.focus());
              }}
            />

            {mode === "worktree" && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  ref={branchInputRef}
                  autoFocus
                  value={branch}
                  disabled={busy}
                  placeholder={t.panel_branch_name_placeholder}
                  onChange={(e) => setBranch(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void createWorktreeOnly();
                    } else if (e.key === "Escape") {
                      setMode("local");
                    }
                  }}
                  className="tc-mono tc-sq-ctl h-8 min-w-0 flex-1 bg-[color-mix(in_srgb,var(--bg)_70%,transparent)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none"
                  style={{ boxShadow: "inset 0 0 0 1px var(--border-hover)" }}
                />
                <button
                  type="button"
                  disabled={!branch.trim() || busy}
                  onClick={() => void createWorktreeOnly()}
                  className="tc-sq-ctl h-8 shrink-0 px-2.5 text-[12px] font-medium disabled:opacity-45"
                  style={{ background: "var(--amber)", color: "var(--bg)" }}
                  title={
                    defaultLaunch
                      ? `Create worktree & start ${defaultLaunch.label}`
                      : "Create worktree"
                  }
                >
                  {busy ? "…" : t.nav_create}
                </button>
              </div>
            )}
          </div>

          {mode === "cloud" && <CloudLaunchPanel onLaunch={launchCloud} />}

          {/* Folder Default 1-Click Card */}
          {mode !== "cloud" && defaultLaunch && (
            <div className="mb-1.5 px-1">
              <div
                className="rounded-lg border p-0.5"
                style={{
                  borderColor: "color-mix(in srgb, var(--amber) 35%, transparent)",
                  background: "color-mix(in srgb, var(--amber) 6%, transparent)",
                }}
              >
                <AgentOption
                  type={
                    defaultLaunch.customAgent
                      ? "custom"
                      : defaultLaunch.profile?.harnessId ?? defaultLaunch.entry.terminalType ?? "claude"
                  }
                  iconUrl={defaultLaunch.customAgent?.iconUrl}
                  name={defaultLaunch.label}
                  badge="Default"
                  detail={
                    mode === "worktree"
                      ? branch.trim()
                        ? `Create "${branch.trim()}" & start`
                        : "Enter branch name above, then click"
                      : "Folder default · 1-click launch"
                  }
                  affordance="launch"
                  first
                  disabled={busy}
                  role="menuitem"
                  onPick={() =>
                    void launchPicked(
                      defaultLaunch.entry,
                      defaultLaunch.profile,
                      defaultLaunch.customAgent,
                    )
                  }
                />
              </div>
            </div>
          )}

          {mode !== "cloud" && (
            <>
              <NewAgentTiles
                role="menuitem"
                actionLabel={t.nav_new_chat_with}
                onPick={(entry, profile, customAgent) =>
                  void launchPicked(entry, profile, customAgent)
                }
              />
              <div className="tc-ap-rule" />
              <button
                type="button"
                role="menuitem"
                data-pick=""
                disabled={busy}
                className="tc-ap-row"
                onClick={() => void launchPicked(dockEntry("shell"))}
              >
                <span className="tc-ap-mark">
                  <DockIcon art={dockEntry("shell").art} scale={0.62} />
                </span>
                <span className="flex-1">
                  {mode === "worktree" ? "New Terminal in worktree" : t.nav_new_terminal}
                </span>
              </button>
            </>
          )}
        </PickerPopover>
      )}
    </>
  );
}
