import { Dropdown, Checkbox, Segmented, Switch, Modal } from "./ui/parts";
import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Pin,
  Play,
  Plus,
  RotateCcw,
  Share2,
  ShieldCheck,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import {
  inferScriptKind,
  isSafeCopyPattern,
  sanitizeScriptId,
  type EffectiveFolderConfig,
  type FolderDefaultAgent,
  type FolderScript,
  type FolderScriptKind,
  type FolderWorkspaceMode,
  type LocalFolderSettings,
} from "../../shared/folder-config";
import type { ProfileHarnessId } from "../../shared/harness-profiles";
import { useFolderConfigStore, type FolderSettingsTab } from "../stores/folderConfigStore";
import { useHarnessProfilesStore, selectEnabledProfiles } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore, selectEnabledCustomAgents } from "../stores/customAgentsStore";
import { useAccountsStore } from "../stores/accountsStore";
import { useProjectStore } from "../stores/projectStore";
import { useNotificationStore } from "../stores/notificationStore";
import {
  confirmAndTrustRepoScripts,
  formatRepoConfigLabel,
  runFolderScript,
} from "../actions/folderLifecycle";
import { confirmAsync } from "./ui/confirmAsync";
import { useT } from "../i18n/useT";
import { useEditorItems } from "../editors/useEditorItems";
import { createTerminalInScene } from "../actions/terminalSceneActions";
import {
  loadPinnedFolders,
  savePinnedFolders,
  subscribePinnedFolders,
  togglePinnedFolder,
} from "../toolbar/folderPinModel";

const SCRIPT_KIND_OPTIONS: Array<{ value: FolderScriptKind; label: string }> = [
  { value: "setup", label: "Setup" },
  { value: "dev", label: "Dev" },
  { value: "test", label: "Test" },
  { value: "build", label: "Build" },
  { value: "archive", label: "Archive" },
  { value: "custom", label: "Custom" },
];

function serializeDefaultAgentValue(agent: FolderDefaultAgent | null): string {
  if (!agent) return "";
  if (agent.kind === "harness") return `harness:${agent.harnessId}`;
  if (agent.kind === "profile") return `profile:${agent.profileId}`;
  return `custom:${agent.customAgentId}`;
}

function parseDefaultAgentValue(raw: string): FolderDefaultAgent | null {
  if (!raw) return null;
  const idx = raw.indexOf(":");
  if (idx <= 0) return null;
  const kind = raw.slice(0, idx);
  const id = raw.slice(idx + 1);
  if (!id) return null;
  if (kind === "harness") {
    return { kind: "harness", harnessId: id as ProfileHarnessId };
  }
  if (kind === "profile") return { kind: "profile", profileId: id };
  if (kind === "custom") return { kind: "custom", customAgentId: id };
  return null;
}

function kindPillStyle(kind: FolderScriptKind): { bg: string; color: string } {
  switch (kind) {
    case "setup":
      return {
        bg: "color-mix(in srgb, var(--status-warn-ink) 14%, transparent)",
        color: "var(--text-primary)",
      };
    case "dev":
      return {
        bg: "color-mix(in srgb, var(--status-ok-ink) 14%, transparent)",
        color: "var(--status-ok-ink)",
      };
    case "archive":
      return {
        bg: "color-mix(in srgb, var(--status-err-ink) 14%, transparent)",
        color: "var(--status-err-ink)",
      };
    default:
      return {
        bg: "color-mix(in srgb, var(--text-primary) 7%, transparent)",
        color: "var(--text-secondary)",
      };
  }
}

export function FolderSettingsModalHost() {
  const modal = useFolderConfigStore((s) => s.modal);
  const closeModal = useFolderConfigStore((s) => s.closeModal);
  if (!modal) return null;
  return (
    <FolderSettingsModal
      key={modal.folderPath}
      folderPath={modal.folderPath}
      projectName={modal.projectName}
      isGit={modal.isGit}
      initialTab={modal.tab}
      onClose={closeModal}
    />
  );
}

interface ScriptDraft {
  id: string;
  name: string;
  command: string;
  kind: FolderScriptKind;
  runOnWorktreeCreate: boolean;
  waitBeforeAgent: boolean;
  runOnWorktreeArchive: boolean;
  openBrowserUrl: string;
  isNew: boolean;
}

function emptyScriptDraft(): ScriptDraft {
  return {
    id: "",
    name: "",
    command: "",
    kind: "custom",
    runOnWorktreeCreate: false,
    waitBeforeAgent: false,
    runOnWorktreeArchive: false,
    openBrowserUrl: "",
    isNew: true,
  };
}

function FolderSettingsModal({
  folderPath,
  projectName,
  isGit,
  initialTab,
  onClose,
}: {
  folderPath: string;
  projectName: string;
  isGit: boolean;
  initialTab: FolderSettingsTab;
  onClose: () => void;
}) {
  const load = useFolderConfigStore((s) => s.load);
  const save = useFolderConfigStore((s) => s.save);
  const reset = useFolderConfigStore((s) => s.reset);
  const exportRepo = useFolderConfigStore((s) => s.exportRepo);
  const cached = useFolderConfigStore((s) => s.getCached(folderPath));

  const allProfiles = useHarnessProfilesStore((s) => s.profiles);
  const enabledProfiles = useMemo(() => selectEnabledProfiles(allProfiles), [allProfiles]);
  const allCustomAgents = useCustomAgentsStore((s) => s.agents);
  const enabledCustomAgents = useMemo(() => selectEnabledCustomAgents(allCustomAgents), [allCustomAgents]);
  const accounts = useAccountsStore((s) => s.accounts);
  const folderDefaults = useAccountsStore((s) => s.folderDefaults);
  const setFolderAccountDefault = useAccountsStore((s) => s.setFolderDefault);
  const projects = useProjectStore((s) => s.projects);
  const project = useMemo(
    () => projects.find((p) => p.path === folderPath) ?? null,
    [projects, folderPath],
  );
  const t = useT();
  const editorItems = useEditorItems();
  const openInEditors = useMemo(() => editorItems({ path: folderPath }), [editorItems, folderPath]);
  const [pinnedFolders, setPinnedFolders] = useState<string[]>(() => loadPinnedFolders());
  useEffect(() => subscribePinnedFolders(setPinnedFolders), []);
  const isPinned = pinnedFolders.includes(folderPath);
  const [copiedPath, setCopiedPath] = useState(false);

  const [effectiveIsGit, setEffectiveIsGit] = useState<boolean>(isGit);
  const [settingUpGit, setSettingUpGit] = useState(false);
  useEffect(() => {
    setEffectiveIsGit(isGit);
  }, [isGit]);

  const [tab, setTab] = useState<FolderSettingsTab>(initialTab);
  const [config, setConfig] = useState<EffectiveFolderConfig | null>(cached ?? null);
  const [hydrated, setHydrated] = useState<boolean>(Boolean(cached));
  const [branches, setBranches] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Editable draft fields (initialized from cached config if available)
  const [defaultAgentValue, setDefaultAgentValue] = useState(
    cached ? serializeDefaultAgentValue(cached.defaultAgent) : "",
  );
  const [defaultAgentTouched, setDefaultAgentTouched] = useState(
    cached?.localOverride?.defaultAgent !== undefined,
  );
  const [workspaceMode, setWorkspaceMode] = useState<FolderWorkspaceMode>(
    cached?.workspaceMode ?? "local",
  );
  const [workspaceModeTouched, setWorkspaceModeTouched] = useState(
    cached?.localOverride?.workspaceMode !== undefined,
  );
  const [baseBranch, setBaseBranch] = useState(cached?.baseBranch ?? "");
  const [baseBranchTouched, setBaseBranchTouched] = useState(
    cached?.localOverride?.baseBranch !== undefined,
  );
  const [copyFiles, setCopyFiles] = useState<string[]>(cached ? [...cached.copyFiles] : []);
  const [copyFilesTouched, setCopyFilesTouched] = useState(
    cached?.localOverride?.copyFiles !== undefined && cached?.localOverride?.copyFiles !== null,
  );
  const [newCopyPattern, setNewCopyPattern] = useState("");
  const [scripts, setScripts] = useState<FolderScript[]>(
    cached ? cached.scripts.map((s) => ({ ...s })) : [],
  );
  const [scriptsTouched, setScriptsTouched] = useState(
    cached?.localOverride?.scripts !== undefined && cached?.localOverride?.scripts !== null,
  );
  const [autoSetupWorktrees, setAutoSetupWorktrees] = useState(
    cached?.autoSetupWorktrees ?? true,
  );
  const [autoSetupTouched, setAutoSetupTouched] = useState(
    cached?.localOverride?.autoSetupWorktrees !== undefined,
  );
  const [waitForSetupBeforeAgent, setWaitForSetupBeforeAgent] = useState(
    cached?.waitForSetupBeforeAgent ?? true,
  );
  const [waitForSetupTouched, setWaitForSetupTouched] = useState(
    cached?.localOverride?.waitForSetupBeforeAgent !== undefined,
  );
  const [openDefaultAgentOnWorktree, setOpenDefaultAgentOnWorktree] = useState(
    cached?.openDefaultAgentOnWorktree ?? true,
  );
  const [openDefaultAgentTouched, setOpenDefaultAgentTouched] = useState(
    cached?.localOverride?.openDefaultAgentOnWorktree !== undefined,
  );

  const [editingScript, setEditingScript] = useState<ScriptDraft | null>(null);

  const hydrateDraft = (cfg: EffectiveFolderConfig) => {
    setConfig(cfg);
    setHydrated(true);
    setDefaultAgentValue(serializeDefaultAgentValue(cfg.defaultAgent));
    setDefaultAgentTouched(cfg.localOverride?.defaultAgent !== undefined);
    setWorkspaceMode(cfg.workspaceMode);
    setWorkspaceModeTouched(cfg.localOverride?.workspaceMode !== undefined);
    setBaseBranch(cfg.baseBranch ?? "");
    setBaseBranchTouched(cfg.localOverride?.baseBranch !== undefined);
    setCopyFiles([...cfg.copyFiles]);
    setCopyFilesTouched(cfg.localOverride?.copyFiles !== undefined && cfg.localOverride?.copyFiles !== null);
    setScripts(cfg.scripts.map((s) => ({ ...s })));
    setScriptsTouched(cfg.localOverride?.scripts !== undefined && cfg.localOverride?.scripts !== null);
    setAutoSetupWorktrees(cfg.autoSetupWorktrees);
    setAutoSetupTouched(cfg.localOverride?.autoSetupWorktrees !== undefined);
    setWaitForSetupBeforeAgent(cfg.waitForSetupBeforeAgent);
    setWaitForSetupTouched(cfg.localOverride?.waitForSetupBeforeAgent !== undefined);
    setOpenDefaultAgentOnWorktree(cfg.openDefaultAgentOnWorktree);
    setOpenDefaultAgentTouched(cfg.localOverride?.openDefaultAgentOnWorktree !== undefined);
  };

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    let active = true;
    void load(folderPath, true).then((cfg) => {
      if (active && cfg) hydrateDraft(cfg);
    });
    if (effectiveIsGit && window.feynest?.git?.branches) {
      void window.feynest.git
        .branches(folderPath)
        .then((list) => {
          if (!active) return;
          const localNames = list.filter((b) => !b.isRemote).map((b) => b.name);
          setBranches(localNames);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [folderPath, effectiveIsGit, load]);

  const handleTogglePin = () => {
    const next = togglePinnedFolder(pinnedFolders, folderPath);
    setPinnedFolders(next);
    savePinnedFolders(next);
  };

  const handleCopyPath = () => {
    void navigator.clipboard?.writeText(folderPath);
    useNotificationStore.getState().notify("info", `Copied ${folderPath}`);
    setCopiedPath(true);
    window.setTimeout(() => setCopiedPath(false), 1600);
  };

  const handleNewTerminal = () => {
    if (!project) return;
    const worktree = project.worktrees.find((w) => w.isPrimary) ?? project.worktrees[0];
    if (!worktree) return;
    createTerminalInScene({ projectId: project.id, worktreeId: worktree.id, type: "shell" });
    onClose();
  };

  const handleInitGit = () => {
    if (settingUpGit || effectiveIsGit) return;
    const targetPath =
      project?.worktrees.find((w) => w.isPrimary)?.path ??
      project?.worktrees[0]?.path ??
      folderPath;
    setSettingUpGit(true);
    void window.feynest.git
      .init(targetPath)
      .then(() => {
        setEffectiveIsGit(true);
        window.dispatchEvent(new CustomEvent("feynest:git-changed", { detail: { path: folderPath } }));
        useNotificationStore.getState().notify("info", `Initialized git in ${projectName}`);
      })
      .catch((error: unknown) => {
        useNotificationStore
          .getState()
          .notify("warn", error instanceof Error ? error.message : String(error));
      })
      .finally(() => setSettingUpGit(false));
  };

  const handleRemoveFolder = async () => {
    if (!project) return;
    const terminals = project.worktrees.reduce((n, w) => n + w.terminals.length, 0);
    const ok = await confirmAsync({
      title: t.folder_remove_title(project.name),
      body:
        terminals > 0
          ? t.panel_project_remove_confirm_with_terminals(project.name, terminals)
          : t.panel_project_remove_confirm(project.name),
      confirmLabel: t.folder_remove_action,
      confirmTone: "danger",
      focusCancel: true,
    });
    if (!ok) return;
    useProjectStore.getState().removeProject(project.id);
    useNotificationStore.getState().notify("info", t.panel_project_removed(project.name));
    onClose();
  };

  const claudeAccounts = useMemo(
    () => accounts.filter((a) => a.harness === "claude"),
    [accounts],
  );
  const codexAccounts = useMemo(
    () => accounts.filter((a) => a.harness === "codex"),
    [accounts],
  );
  const currentFolderAccounts = folderDefaults[folderPath] ?? {};

  const hasUntrustedScripts = Boolean(config?.repoScriptsHash && !config.repoScriptsTrusted);

  const ensureScriptsTrustedForEditing = async (): Promise<boolean> => {
    if (!hasUntrustedScripts || !config) return true;
    const trusted = await confirmAndTrustRepoScripts(projectName, folderPath, config);
    if (!trusted) return false;
    // Update trust metadata without clobbering any unsaved draft fields in the modal.
    setConfig(trusted);
    return true;
  };

  const buildLocalPayload = (): LocalFolderSettings => {
    const payload: LocalFolderSettings = {};
    if (defaultAgentTouched) {
      const parsed = parseDefaultAgentValue(defaultAgentValue);
      const existing = config?.localOverride?.defaultAgent ?? config?.defaultAgent ?? null;
      if (
        parsed &&
        parsed.kind === "harness" &&
        existing &&
        existing.kind === "harness" &&
        existing.harnessId === parsed.harnessId &&
        existing.model
      ) {
        payload.defaultAgent = { ...parsed, model: existing.model };
      } else {
        payload.defaultAgent = parsed;
      }
    }
    if (workspaceModeTouched) {
      payload.workspaceMode = workspaceMode;
    }
    if (baseBranchTouched) {
      payload.baseBranch = baseBranch.trim() || null;
    }
    if (autoSetupTouched) {
      payload.autoSetupWorktrees = autoSetupWorktrees;
    }
    if (waitForSetupTouched) {
      payload.waitForSetupBeforeAgent = waitForSetupBeforeAgent;
    }
    if (openDefaultAgentTouched) {
      payload.openDefaultAgentOnWorktree = openDefaultAgentOnWorktree;
    }
    if (copyFilesTouched) {
      payload.copyFiles = [...copyFiles];
    }
    if (scriptsTouched) {
      payload.scripts = scripts.map((s) => ({ ...s, source: "local" }));
    }
    return payload;
  };

  const handleSave = async () => {
    if (saving || !hydrated) return;
    setSaving(true);
    try {
      const updated = await save(folderPath, buildLocalPayload());
      if (updated) {
        hydrateDraft(updated);
        useNotificationStore.getState().notify("info", `Saved folder settings for ${projectName}`);
        onClose();
      }
    } catch (err) {
      useNotificationStore
        .getState()
        .notify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    const ok = await confirmAsync({
      title: `Reset local settings for ${projectName}?`,
      body: "Clears your local overrides in Feynest. Any repository config (.feynest.json, conductor.json, etc.) and auto-detected scripts will take effect again.",
      confirmLabel: "Reset Local Overrides",
      confirmTone: "danger",
      focusCancel: true,
    });
    if (!ok) return;
    const updated = await reset(folderPath);
    if (updated) {
      hydrateDraft(updated);
      useNotificationStore.getState().notify("info", `Reset local settings for ${projectName}`);
    }
  };

  const handleExportRepo = async () => {
    if (exporting || !hydrated) return;
    if (hasUntrustedScripts) {
      const trusted = await ensureScriptsTrustedForEditing();
      if (!trusted) return;
    }
    const ok = await confirmAsync({
      title: `Save .feynest.json in ${projectName}?`,
      body: "Writes your folder's default workspace mode, copy patterns, and project actions into .feynest.json so teammates can share them. No credentials or API keys are ever written.",
      confirmLabel: "Write .feynest.json",
    });
    if (!ok) return;
    setExporting(true);
    try {
      // Persist current edits first so the exported file reflects everything in the modal.
      await save(folderPath, buildLocalPayload());
      const res = await exportRepo(folderPath);
      if (res.ok) {
        hydrateDraft(res.config);
        useNotificationStore.getState().notify("info", `Wrote ${projectName}/.feynest.json`);
      } else {
        useNotificationStore.getState().notify("error", res.error);
      }
    } catch (err) {
      useNotificationStore
        .getState()
        .notify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  };

  const addCopyPattern = (pattern: string) => {
    const cleaned = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
    if (!cleaned) return;
    if (!isSafeCopyPattern(cleaned)) {
      useNotificationStore
        .getState()
        .notify("warn", `Invalid pattern "${cleaned}" (must be relative, no .. or .git).`);
      return;
    }
    if (!copyFiles.includes(cleaned)) {
      setCopyFiles((prev) => [...prev, cleaned]);
      setCopyFilesTouched(true);
    }
    setNewCopyPattern("");
  };

  const removeCopyPattern = (pattern: string) => {
    setCopyFiles((prev) => prev.filter((p) => p !== pattern));
    setCopyFilesTouched(true);
  };

  const commitScriptDraft = () => {
    if (!editingScript) return;
    const name = editingScript.name.trim();
    const command = editingScript.command.trim();
    if (!name || !command) {
      useNotificationStore.getState().notify("warn", "Script name and command are required.");
      return;
    }
    const nextScript: FolderScript = {
      id: editingScript.isNew
        ? sanitizeScriptId(name, scripts.length)
        : editingScript.id,
      name,
      command,
      kind: editingScript.kind,
      runOnWorktreeCreate: editingScript.runOnWorktreeCreate || undefined,
      waitBeforeAgent: editingScript.runOnWorktreeCreate
        ? editingScript.waitBeforeAgent
        : undefined,
      runOnWorktreeArchive: editingScript.runOnWorktreeArchive || undefined,
      openBrowserUrl: editingScript.openBrowserUrl.trim() || undefined,
      source: "local",
    };

    setScripts((prev) => {
      if (editingScript.isNew) {
        let id = nextScript.id;
        let suffix = 2;
        while (prev.some((s) => s.id === id)) {
          id = `${nextScript.id}-${suffix}`;
          suffix += 1;
        }
        return [...prev, { ...nextScript, id }];
      }
      return prev.map((s) => (s.id === editingScript.id ? nextScript : s));
    });
    setScriptsTouched(true);
    setEditingScript(null);
  };

  const deleteScript = (id: string) => {
    setScripts((prev) => prev.filter((s) => s.id !== id));
    setScriptsTouched(true);
  };

  const importDetectedScript = (detected: FolderScript) => {
    setScripts((prev) => {
      if (prev.some((s) => s.command === detected.command && s.name === detected.name)) {
        return prev;
      }
      let id = detected.id;
      let suffix = 2;
      while (prev.some((s) => s.id === id)) {
        id = `${detected.id}-${suffix}`;
        suffix += 1;
      }
      return [...prev, { ...detected, id, source: "local" }];
    });
    setScriptsTouched(true);
  };

  const runScriptPreview = async (script: FolderScript) => {
    if (!project) return;
    const primary = project.worktrees.find((w) => w.isPrimary) ?? project.worktrees[0];
    if (!primary) return;
    // Save local scripts first if edited so main resolves the exact latest command
    if (scriptsTouched) {
      const updated = await save(folderPath, buildLocalPayload());
      if (updated) hydrateDraft(updated);
    }
    await runFolderScript({ project, worktree: primary, script });
  };

  const detectedSuggestions = useMemo(() => {
    if (!config) return [];
    return config.detected.detectedScripts.filter(
      (d) => !scripts.some((s) => s.command === d.command),
    );
  }, [config, scripts]);

  const detectedEnvSuggestions = useMemo(() => {
    if (!config) return [];
    return config.detected.detectedCopyFiles.filter((f) => !copyFiles.includes(f));
  }, [config, copyFiles]);

  const provenanceLabel = useMemo(() => {
    if (!config) return "Loading…";
    const parts: string[] = [];
    if (config.hasLocalOverride) parts.push("Local override");
    if (config.repoConfigFormat) parts.push(formatRepoConfigLabel(config.repoConfigFormat));
    if (config.hasWorktreeInclude) parts.push(".worktreeinclude");
    if (parts.length === 0) {
      parts.push(
        config.detected.packageManager
          ? `Auto-detected (${config.detected.packageManager})`
          : "Global defaults",
      );
    }
    return parts.join(" · ");
  }, [config]);

  return (
    <Modal open onClose={() => editingScript ? setEditingScript(null) : onClose()}
      title={`Folder Settings — ${projectName}`} hideHeader width="min(680px, 92vw)"
      bodyClassName="!p-0 flex min-h-0 flex-col" className="max-h-[86vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--divider)] px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--divider-strong)]"
              style={{
                background: "var(--surface-card)",
                color: "var(--text-primary)",
              }}
            >
              {effectiveIsGit ? <FolderGit2 size={18} /> : <FolderOpen size={18} />}
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
                Folder Settings — {projectName}
              </h2>
              <p className="tc-mono truncate text-[11.5px] text-[var(--text-muted)]" title={folderPath}>
                {folderPath}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close folder settings"
            className="tc-btn tc-sq-sm inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={15} />
          </button>
        </div>

        {/* Tabs + Provenance bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] px-6 py-2.5">
          <Segmented value={tab} onChange={setTab} label="Folder settings sections" options={[
            {value: "defaults", label: "Defaults"},
            {value: "scripts", label: <>Actions &amp; Worktrees{scripts.length > 0 && <span className="ml-1.5 text-[11px] opacity-70">{scripts.length}</span>}</>},
          ]} />
          <span className="tc-mono rounded-full border border-[var(--divider)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            {provenanceLabel}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === "defaults" ? (
            <div className="flex flex-col gap-5">
              {/* Folder shortcuts & sidebar pinning (merged from folder row options) */}
              <div className="flex flex-col gap-3 rounded-xl border border-[var(--divider)] p-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <Pin size={14} className="shrink-0 text-[var(--text-muted)]" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        Pin folder to top
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        Keep {projectName} pinned at the top of the sidebar folder list.
                      </div>
                    </div>
                  </div>
                  <Switch
                    checked={isPinned}
                    onChange={handleTogglePin}
                    label={isPinned ? `Unpin ${projectName}` : `Pin ${projectName} to top`}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--divider)] pt-3">
                  {project && (
                    <button
                      type="button"
                      data-tone="neutral"
                      onClick={handleNewTerminal}
                      className="tc-btn !h-7 !px-2.5 !text-[12px]"
                    >
                      <Terminal size={12} /> {t.panel_new_terminal}
                    </button>
                  )}
                  <button
                    type="button"
                    data-tone="neutral"
                    onClick={handleCopyPath}
                    className="tc-btn !h-7 !px-2.5 !text-[12px]"
                  >
                    {copiedPath ? <Check size={12} /> : <Copy size={12} />}
                    {copiedPath ? "Copied" : "Copy path"}
                  </button>
                  {openInEditors.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      data-tone="neutral"
                      onClick={item.onClick}
                      className="tc-btn !h-7 !px-2.5 !text-[12px]"
                    >
                      <ExternalLink size={12} /> {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Default Agent / Profile */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  Default Agent or Profile
                </label>
                <Dropdown label={"FolderSettingsModal defaultAgentValue"} value={defaultAgentValue} onChange={(next) => {
                    setDefaultAgentValue(next);
                    setDefaultAgentTouched(true);
                  }} options={[{value:"",label:"Use global default (no folder override)"}, ...["claude","codex","antigravity","opencode"].map((id)=>({value: "harness:"+id,label: ({claude:"Claude Code",codex:"Codex",antigravity:"Antigravity",opencode:"OpenCode"})[id]!,detail:"Built-in Agents"})), ...enabledProfiles.map(p=>({value: "profile:"+p.id,label:p.label+" ("+p.harnessId+")",detail:"Named Harness Profiles"})), ...enabledCustomAgents.map(a=>({value:"custom:"+a.id,label:a.name+" ("+a.protocol.toUpperCase()+")",detail:"ACP & Custom CLIs"}))]}  />
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  Highlighted at the top of this folder&apos;s + menu and auto-launched in new worktrees.
                </p>
              </div>

              {/* Per-Folder Sign-in Accounts (Unified with T-105) */}
              {(claudeAccounts.length > 1 || codexAccounts.length > 1) && (
                <div className="rounded-xl border border-[var(--divider)] p-4">
                  <div className="mb-2.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                    Default Sign-in Accounts for This Folder
                  </div>
                  <div className="flex flex-col gap-2.5">
                    {claudeAccounts.length > 1 && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[var(--text-secondary)]">Claude Code</span>
                        <Dropdown label={"FolderSettingsModal currentFolderAccounts claude      "} value={currentFolderAccounts.claude ?? ""} onChange={(next) => {
                            void setFolderAccountDefault(
                              folderPath,
                              "claude",
                              next || null,
                            );
                          }} options={[{value: "", label: ["Use global Claude default"].join(" ").trim()},
...(claudeAccounts.map((a) => (
                            ({value: a.id, label: [(a.label),(a.email ? `(${a.email})` : "")].join(" ").trim()})
                          )))]}  />
                      </div>
                    )}
                    {codexAccounts.length > 1 && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[var(--text-secondary)]">Codex</span>
                        <Dropdown label={"FolderSettingsModal currentFolderAccounts codex      "} value={currentFolderAccounts.codex ?? ""} onChange={(next) => {
                            void setFolderAccountDefault(
                              folderPath,
                              "codex",
                              next || null,
                            );
                          }} options={[{value: "", label: ["Use global Codex default"].join(" ").trim()},
...(codexAccounts.map((a) => (
                            ({value: a.id, label: [(a.label),(a.email ? `(${a.email})` : "")].join(" ").trim()})
                          )))]}  />
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Git Tracking / Workspace Mode & Base Branch */}
              {!effectiveIsGit ? (
                <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--divider)] p-4">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <FolderGit2 size={16} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        {t.nav_not_git}
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                        Initialize git in this folder to unlock Changes, History, and isolated worktrees.
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-tone="neutral"
                    disabled={settingUpGit}
                    onClick={handleInitGit}
                    title={t.nav_git_setup_hint}
                    className="tc-btn shrink-0"
                  >
                    <GitBranch size={13} />
                    {settingUpGit ? "Setting up…" : `${t.nav_git_setup} git`}
                  </button>
                </div>
              ) : (
                <>
                  <div className="flex flex-col gap-2">
                    <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Default Workspace Mode
                    </span>
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => {
                          setWorkspaceMode("local");
                          setWorkspaceModeTouched(true);
                        }}
                        className="flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors"
                        style={{
                          borderColor:
                            workspaceMode === "local" ? "var(--divider-strong)" : "var(--divider)",
                          background:
                            workspaceMode === "local"
                              ? "var(--surface-card)"
                              : "transparent",
                        }}
                      >
                        <span className="text-[13px] font-medium text-[var(--text-primary)]">
                          Current checkout
                        </span>
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                          Start chats directly in this folder&apos;s active branch.
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setWorkspaceMode("worktree");
                          setWorkspaceModeTouched(true);
                        }}
                        className="flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors"
                        style={{
                          borderColor:
                            workspaceMode === "worktree" ? "var(--divider-strong)" : "var(--divider)",
                          background:
                            workspaceMode === "worktree"
                              ? "var(--surface-card)"
                              : "transparent",
                        }}
                      >
                        <span className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                          <GitBranch size={13} /> New git worktree
                        </span>
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                          Isolate each task on its own branch with its own port.
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Default Base Branch (for new worktrees)
                    </label>
                    <Dropdown label={"FolderSettingsModal baseBranch"} value={baseBranch} onChange={(next) => {
                        setBaseBranch(next);
                        setBaseBranchTouched(true);
                      }} options={[{value: "", label: ["Current HEAD branch"].join(" ").trim()},
...(branches.map((b) => (
                        ({value: b, label: [(b)].join(" ").trim()})
                      )))]}  />
                  </div>

                  {/* Worktree automation checkboxes */}
                  <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--divider)] p-4">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Worktree Lifecycle
                    </div>
                    <Checkbox checked={autoSetupWorktrees} onChange={(checked) => {
                          setAutoSetupWorktrees(checked);
                          setAutoSetupTouched(true);
                        }}  label={<><span>Automatically run Setup scripts when creating a new worktree</span></>} />
                    <Checkbox checked={waitForSetupBeforeAgent} onChange={(checked) => {
                          setWaitForSetupBeforeAgent(checked);
                          setWaitForSetupTouched(true);
                        }} disabled={!autoSetupWorktrees} label={<><span>
                        Wait for Setup to finish before launching the agent (prevents missing dependency errors)
                      </span></>} />
                    <Checkbox checked={openDefaultAgentOnWorktree} onChange={(checked) => {
                          setOpenDefaultAgentOnWorktree(checked);
                          setOpenDefaultAgentTouched(true);
                        }}  label={<><span>Open a chat with this folder&apos;s default agent after creating a worktree</span></>} />
                  </div>
                </>
              )}

              {/* Remove folder from workdesk */}
              {project && (
                <div
                  className="flex items-center justify-between gap-4 rounded-xl border p-4"
                  style={{
                    borderColor: "color-mix(in srgb, var(--status-err-ink) 25%, transparent)",
                  }}
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Remove from workdesk
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                      Removes {projectName} from this workdesk. Your files on disk stay untouched.
                    </div>
                  </div>
                  <button
                    type="button"
                    data-tone="danger"
                    onClick={() => void handleRemoveFolder()}
                    className="tc-btn shrink-0"
                  >
                    <Trash2 size={13} /> {t.folder_remove_action}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {/* Repo trust banner if repo scripts exist & aren't trusted yet */}
              {config && config.repoScriptsHash && !config.repoScriptsTrusted && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
                  style={{
                    borderColor: "color-mix(in srgb, var(--status-warn-ink) 40%, transparent)",
                    background: "var(--surface-card)",
                  }}
                >
                  <div className="min-w-0 text-[12px] text-[var(--text-primary)]">
                    <span className="font-medium">
                      Scripts loaded from{" "}
                      {config.repoConfigFormat
                        ? formatRepoConfigLabel(config.repoConfigFormat)
                        : "auto-detected project files"}
                    </span>{" "}
                    require your trust before running or customizing.
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void confirmAndTrustRepoScripts(projectName, folderPath, config).then(
                        (updated) => {
                          if (updated) hydrateDraft(updated);
                        },
                      );
                    }}
                    className="tc-btn tc-sq-ctl inline-flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12px] font-medium"
                    style={{ background: "var(--status-warn-ink)", color: "var(--bg)" }}
                  >
                    <ShieldCheck size={13} /> Review &amp; Trust
                  </button>
                </div>
              )}

              {/* Declarative untracked file copy (.env*, .worktreeinclude) */}
              {effectiveIsGit && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--divider)] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                        Copy Untracked Files into New Worktrees
                      </div>
                      <div className="text-[11.5px] text-[var(--text-muted)]">
                        No bash boilerplate needed — matched files are copied safely without overwriting tracked files.
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {copyFiles.map((pattern) => (
                      <span
                        key={pattern}
                        className="tc-mono inline-flex items-center gap-1.5 rounded-md border border-[var(--divider)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] text-[var(--text-primary)]"
                      >
                        {pattern}
                        <button
                          type="button"
                          onClick={() => removeCopyPattern(pattern)}
                          aria-label={`Remove ${pattern}`}
                          className="text-[var(--text-muted)] hover:text-[var(--status-err-ink)]"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                    {copyFiles.length === 0 && (
                      <span className="text-[11.5px] text-[var(--text-muted)]">
                        None configured yet.
                      </span>
                    )}
                  </div>
                  {detectedEnvSuggestions.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-[var(--text-muted)]">Detected:</span>
                      {detectedEnvSuggestions.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => addCopyPattern(f)}
                          className="tc-mono rounded-md border border-dashed border-[var(--border-hover)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--status-warn-ink)] hover:text-[var(--text-primary)]"
                        >
                          + {f}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2 pt-0.5">
                    <input
                      value={newCopyPattern}
                      onChange={(e) => setNewCopyPattern(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addCopyPattern(newCopyPattern);
                        }
                      }}
                      placeholder=".env.local, config/*.secret.json…"
                      className="tc-mono tc-sq-ctl h-8 flex-1 border border-[var(--divider)] bg-[var(--bg)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--focus-ring)]"
                    />
                    <button
                      type="button"
                      onClick={() => addCopyPattern(newCopyPattern)}
                      disabled={!newCopyPattern.trim()}
                      className="tc-btn tc-sq-ctl inline-flex h-8 items-center gap-1 border border-[var(--divider)] px-2.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--surface-card-hover)] disabled:opacity-40"
                    >
                      <Plus size={12} /> Add
                    </button>
                  </div>
                </div>
              )}

              {/* Project Actions (Scripts) */}
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Project Actions
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                      1-click actions for this folder &amp; its worktrees. Receives{" "}
                      <code className="tc-mono text-[11px] text-[var(--text-secondary)]">
                        $FEYNEST_PORT
                      </code>{" "}
                      and{" "}
                      <code className="tc-mono text-[11px] text-[var(--text-secondary)]">
                        $FEYNEST_ROOT_PATH
                      </code>
                      .
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void ensureScriptsTrustedForEditing().then((ok) => {
                        if (ok) setEditingScript(emptyScriptDraft());
                      });
                    }}
                    className="tc-btn tc-sq-ctl inline-flex h-7 shrink-0 items-center gap-1 border border-[var(--divider)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-card-hover)]"
                  >
                    <Plus size={12} /> Add Action
                  </button>
                </div>

                {/* Inline Add / Edit Script Editor */}
                {editingScript && (
                  <div
                    className="flex flex-col gap-3 rounded-xl border p-4"
                    style={{
                      borderColor: "color-mix(in srgb, var(--status-warn-ink) 45%, transparent)",
                      background: "var(--bg)",
                    }}
                  >
                    <div className="grid grid-cols-[1fr_130px] gap-2.5">
                      <input
                        autoFocus
                        value={editingScript.name}
                        onChange={(e) => {
                          const name = e.target.value;
                          setEditingScript((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  name,
                                  kind: prev.isNew
                                    ? inferScriptKind(name, prev.command)
                                    : prev.kind,
                                }
                              : null,
                          );
                        }}
                        placeholder="Action name (e.g. Dev, Setup, Test)"
                        className="tc-btn tc-sq-ctl h-8 border border-[var(--divider)] bg-[var(--surface-card)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--focus-ring)]"
                      />
                      <Dropdown label={"FolderSettingsModal editingScript kind"} value={editingScript.kind} onChange={(next) => {
                          const kind = next as FolderScriptKind;
                          setEditingScript((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  kind,
                                  runOnWorktreeCreate:
                                    kind === "setup" ? true : prev.runOnWorktreeCreate,
                                  waitBeforeAgent:
                                    kind === "setup" ? true : prev.waitBeforeAgent,
                                  runOnWorktreeArchive:
                                    kind === "archive" ? true : prev.runOnWorktreeArchive,
                                }
                              : null,
                          );
                        }} options={[...(SCRIPT_KIND_OPTIONS.map((opt) => (
                          ({value: opt.value, label: [(opt.label)].join(" ").trim()})
                        )))]}  />
                    </div>
                    <input
                      value={editingScript.command}
                      onChange={(e) =>
                        setEditingScript((prev) =>
                          prev ? { ...prev, command: e.target.value } : null,
                        )
                      }
                      placeholder="Command (e.g. pnpm dev --port $FEYNEST_PORT)"
                      className="tc-mono tc-sq-ctl h-8 border border-[var(--divider)] bg-[var(--surface-card)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--focus-ring)]"
                    />
                    <input
                      value={editingScript.openBrowserUrl}
                      onChange={(e) =>
                        setEditingScript((prev) =>
                          prev ? { ...prev, openBrowserUrl: e.target.value } : null,
                        )
                      }
                      placeholder="Optional Preview URL (e.g. http://localhost:$FEYNEST_PORT)"
                      className="tc-mono tc-sq-ctl h-8 border border-[var(--divider)] bg-[var(--surface-card)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--focus-ring)]"
                    />
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-[var(--text-secondary)]">
                      <Checkbox checked={editingScript.runOnWorktreeCreate} onChange={(checked) =>
                            setEditingScript((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    runOnWorktreeCreate: checked,
                                    waitBeforeAgent: checked
                                      ? true
                                      : prev.waitBeforeAgent,
                                  }
                                : null,
                            )}  label={<>Auto on new worktree
                      </>} />
                      {editingScript.runOnWorktreeCreate && (
                        <Checkbox checked={editingScript.waitBeforeAgent} onChange={(checked) =>
                              setEditingScript((prev) =>
                                prev ? { ...prev, waitBeforeAgent: checked } : null,
                              )}  label={<>Wait before agent starts
                        </>} />
                      )}
                      <Checkbox checked={editingScript.runOnWorktreeArchive} onChange={(checked) =>
                            setEditingScript((prev) =>
                              prev ? { ...prev, runOnWorktreeArchive: checked } : null,
                            )}  label={<>Run on worktree archive
                      </>} />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingScript(null)}
                        className="tc-btn tc-sq-ctl h-7 px-2.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={commitScriptDraft}
                        className="tc-btn tc-sq-ctl inline-flex h-7 items-center gap-1 px-3 text-[12px] font-medium"
                        style={{ background: "var(--text-primary)", color: "var(--bg)" }}
                      >
                        <Check size={12} /> {editingScript.isNew ? "Add Action" : "Update"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Script List */}
                <div className="flex flex-col divide-y divide-[var(--divider)] overflow-hidden rounded-xl border border-[var(--divider)]">
                  {scripts.length === 0 ? (
                    <div className="px-4 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                      No actions configured for this folder yet. Add one above or import a detected preset below.
                    </div>
                  ) : (
                    scripts.map((script) => {
                      const pill = kindPillStyle(script.kind);
                      return (
                        <div
                          key={script.id}
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[color-mix(in_srgb,var(--surface-card-hover)_50%,transparent)]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                                {script.name}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide"
                                style={{ background: pill.bg, color: pill.color }}
                              >
                                {script.kind}
                              </span>
                              {script.runOnWorktreeCreate && (
                                <span className="rounded border border-[var(--divider)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  Auto on worktree
                                </span>
                              )}
                              {script.runOnWorktreeArchive && (
                                <span className="rounded border border-[var(--divider)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  Archive hook
                                </span>
                              )}
                              {script.source === "detected" && (
                                <span className="text-[10px] text-[var(--text-muted)]">
                                  auto-detected
                                </span>
                              )}
                            </div>
                            <div
                              className="tc-mono mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]"
                              title={script.command}
                            >
                              {script.command}
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {project && (
                              <button
                                type="button"
                                title={`Run ${script.name}`}
                                onClick={() => void runScriptPreview(script)}
                                className="tc-btn tc-sq-sm inline-flex h-7 w-7 items-center justify-center text-[var(--status-ok-ink)] hover:bg-[var(--surface-card-hover)]"
                              >
                                <Play size={12} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                void ensureScriptsTrustedForEditing().then((ok) => {
                                  if (!ok) return;
                                  setEditingScript({
                                    id: script.id,
                                    name: script.name,
                                    command: script.command,
                                    kind: script.kind,
                                    runOnWorktreeCreate: Boolean(script.runOnWorktreeCreate),
                                    waitBeforeAgent: script.waitBeforeAgent ?? true,
                                    runOnWorktreeArchive: Boolean(script.runOnWorktreeArchive),
                                    openBrowserUrl: script.openBrowserUrl ?? "",
                                    isNew: false,
                                  });
                                });
                              }}
                              className="tc-btn tc-sq-sm h-7 px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)]"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${script.name}`}
                              onClick={() => {
                                void ensureScriptsTrustedForEditing().then((ok) => {
                                  if (ok) deleteScript(script.id);
                                });
                              }}
                              className="tc-btn tc-sq-sm inline-flex h-7 w-7 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--red-soft)] hover:text-[var(--status-err-ink)]"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Quick Presets from repo auto-detection */}
                {detectedSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11.5px] text-[var(--text-muted)]">Quick presets:</span>
                    {detectedSuggestions.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => importDetectedScript(d)}
                        className="tc-mono rounded-md border border-dashed border-[var(--border-hover)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--status-warn-ink)] hover:text-[var(--text-primary)]"
                      >
                        + {d.name} ({d.command})
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider)] px-6 py-3.5">
          <div className="flex items-center gap-2">
            {config?.hasLocalOverride && (
              <button
                type="button"
                onClick={() => void handleReset()}
                className="tc-btn tc-sq-ctl inline-flex h-8 items-center gap-1.5 px-2.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw size={12} /> Reset overrides
              </button>
            )}
            <button
              type="button"
              disabled={!hydrated || exporting || hasUntrustedScripts}
              onClick={() => void handleExportRepo()}
              className="tc-btn tc-sq-ctl inline-flex h-8 items-center gap-1.5 border border-[var(--divider)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-card-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
              title={
                hasUntrustedScripts
                  ? "Review & trust scripts before exporting to .feynest.json"
                  : "Write team-shareable config to .feynest.json in this folder"
              }
            >
              <Share2 size={12} /> {exporting ? "Writing…" : "Save to .feynest.json"}
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="tc-btn tc-sq-ctl h-8 px-3 text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!hydrated || saving}
              onClick={() => void handleSave()}
              className="tc-btn tc-sq-ctl h-8 px-4 text-[12.5px] font-medium disabled:opacity-50"
              style={{ background: "var(--text-primary)", color: "var(--bg)" }}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
    </Modal>
  );
}
