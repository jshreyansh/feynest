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
import { addScripts, type FolderFix } from "../../shared/folder-checkup";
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
import { Button, Checkbox, Dropdown, IconButton, Modal, Segmented, StatusChip, Switch, TextInput } from "./ui/parts";
import { Blank, Block, Item, List, Note, OptionCards } from "./settings/settingsKit";
import "./settings/settings.css";
import { FolderCheckup } from "./FolderCheckup";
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

const BUILT_IN_AGENTS = [["claude", "Claude Code"], ["codex", "Codex"], ["antigravity", "Antigravity"], ["opencode", "OpenCode"]] as const;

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
    setScripts((prev) => addScripts(prev, [detected]));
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

  const appliedFix = (fix: FolderFix, updated: EffectiveFolderConfig) => {
    // It's saved already. Here it only joins what's being edited, so nothing waiting to be saved is lost.
    setConfig(updated);
    if (fix.kind === "scripts") {
      setScripts((prev) => addScripts(prev, fix.scripts));
      setScriptsTouched(true);
    } else if (fix.kind === "copy") {
      setCopyFiles((prev) => [...new Set([...prev, ...fix.files])]);
      setCopyFilesTouched(true);
    }
  };

  const addAction = () => {
    void ensureScriptsTrustedForEditing().then((ok) => {
      if (ok) setEditingScript(emptyScriptDraft());
    });
  };

  const accountRows = [
    { harness: "claude" as const, name: "Claude Code", label: "Default Claude Code account for folder", none: "Use global Claude default", list: claudeAccounts },
    { harness: "codex" as const, name: "Codex", label: "Default Codex account for folder", none: "Use global Codex default", list: codexAccounts },
  ].filter((row) => row.list.length > 1);

  return (
    <Modal open onClose={() => editingScript ? setEditingScript(null) : onClose()}
      title={`Folder Settings — ${projectName}`} hideHeader width="min(680px, 92vw)"
      bodyClassName="!p-0 flex min-h-0 flex-col" className="max-h-[86vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--divider)] px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span className="st-tile" aria-hidden="true">
              {effectiveIsGit ? <FolderGit2 size={16} strokeWidth={1.75} /> : <FolderOpen size={16} strokeWidth={1.75} />}
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-[length:var(--text-md)] font-medium text-[var(--text-primary)]">
                Folder Settings — {projectName}
              </h2>
              <p className="st-code truncate" title={folderPath}>{folderPath}</p>
            </div>
          </div>
          <IconButton label="Close folder settings" onClick={onClose}>
            <X size={15} strokeWidth={1.75} />
          </IconButton>
        </div>

        {/* Tabs + Provenance bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--divider)] px-6 py-2.5">
          <Segmented value={tab} onChange={setTab} label="Folder settings sections" options={[
            {value: "defaults", label: "Defaults"},
            {value: "scripts", label: <>Actions &amp; Worktrees{scripts.length > 0 && <span className="st-block-count ml-1.5">{scripts.length}</span>}</>},
          ]} />
          <span className="tc-meta">{provenanceLabel}</span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === "defaults" ? (
            <div className="flex flex-col gap-6">
              {config && (
                <FolderCheckup
                  folderPath={folderPath}
                  config={config}
                  beforeScripts={ensureScriptsTrustedForEditing}
                  onFixed={appliedFix}
                  onAddAction={() => {
                    setTab("scripts");
                    addAction();
                  }}
                />
              )}

              {/* Folder shortcuts & sidebar pinning (merged from folder row options) */}
              <Block title="This folder">
                <List>
                  <Item
                    icon={Pin}
                    title="Pin folder to top"
                    meta={`Keep ${projectName} pinned at the top of the sidebar folder list.`}
                    actions={<Switch checked={isPinned} onChange={handleTogglePin} label={isPinned ? `Unpin ${projectName}` : `Pin ${projectName} to top`} />}
                  />
                  <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
                    {project && (
                      <Button leading={<Terminal size={13} strokeWidth={1.75} />} onClick={handleNewTerminal}>{t.panel_new_terminal}</Button>
                    )}
                    <Button leading={copiedPath ? <Check size={13} strokeWidth={1.75} /> : <Copy size={13} strokeWidth={1.75} />} onClick={handleCopyPath}>
                      {copiedPath ? "Copied" : "Copy path"}
                    </Button>
                    {openInEditors.map((item) => (
                      <Button key={item.label} leading={<ExternalLink size={13} strokeWidth={1.75} />} onClick={item.onClick}>{item.label}</Button>
                    ))}
                  </div>
                </List>
              </Block>

              {/* Default Agent / Profile, and per-folder sign-in accounts (T-105) */}
              <Block title="Agents">
                <List>
                  <Item
                    title="Default Agent or Profile"
                    meta={<>Highlighted at the top of this folder&apos;s + menu and auto-launched in new worktrees.</>}
                    actions={
                      <Dropdown label="Default agent or profile" value={defaultAgentValue} onChange={(next) => {
                        setDefaultAgentValue(next);
                        setDefaultAgentTouched(true);
                      }} options={[
                        { value: "", label: "Use global default (no folder override)" },
                        ...BUILT_IN_AGENTS.map(([id, label]) => ({ value: `harness:${id}`, label, detail: "Built-in Agents" })),
                        ...enabledProfiles.map((p) => ({ value: `profile:${p.id}`, label: `${p.label} (${p.harnessId})`, detail: "Named Harness Profiles" })),
                        ...enabledCustomAgents.map((a) => ({ value: `custom:${a.id}`, label: `${a.name} (${a.protocol.toUpperCase()})`, detail: "ACP & Custom CLIs" })),
                      ]} />
                    }
                  />
                  {accountRows.map((row) => (
                    <Item
                      key={row.harness}
                      title={`${row.name} account`}
                      meta="Default sign-in account for this folder"
                      actions={
                        <Dropdown label={row.label} value={currentFolderAccounts[row.harness] ?? ""} onChange={(next) => {
                          void setFolderAccountDefault(folderPath, row.harness, next || null);
                        }} options={[
                          { value: "", label: row.none },
                          ...row.list.map((a) => ({ value: a.id, label: a.email ? `${a.label} (${a.email})` : a.label })),
                        ]} />
                      }
                    />
                  ))}
                </List>
              </Block>

              {/* Git Tracking / Workspace Mode & Base Branch */}
              {!effectiveIsGit ? (
                <List>
                  <Item
                    icon={FolderGit2}
                    title={t.nav_not_git}
                    meta="Initialize git in this folder to unlock Changes, History, and isolated worktrees."
                    actions={
                      <Button leading={<GitBranch size={13} strokeWidth={1.75} />} disabled={settingUpGit} onClick={handleInitGit} title={t.nav_git_setup_hint}>
                        {settingUpGit ? "Setting up…" : `${t.nav_git_setup} git`}
                      </Button>
                    }
                  />
                </List>
              ) : (
                <>
                  <Block title="Default Workspace Mode">
                    <OptionCards
                      label="Default Workspace Mode"
                      columns={2}
                      value={workspaceMode}
                      onChange={(next) => {
                        setWorkspaceMode(next);
                        setWorkspaceModeTouched(true);
                      }}
                      options={[
                        { value: "local", label: "Current checkout", tile: <span className="st-tile" aria-hidden="true"><FolderOpen size={15} strokeWidth={1.75} /></span>, hint: <span className="whitespace-normal">Start chats directly in this folder&apos;s active branch.</span> },
                        { value: "worktree", label: "New git worktree", tile: <span className="st-tile" aria-hidden="true"><GitBranch size={15} strokeWidth={1.75} /></span>, hint: <span className="whitespace-normal">Isolate each task on its own branch with its own port.</span> },
                      ]}
                    />
                  </Block>

                  <Block title="Worktree Lifecycle">
                    <List>
                      <Item
                        title="Default Base Branch (for new worktrees)"
                        actions={
                          <Dropdown label="Default base branch" value={baseBranch} onChange={(next) => {
                            setBaseBranch(next);
                            setBaseBranchTouched(true);
                          }} options={[{ value: "", label: "Current HEAD branch" }, ...branches.map((b) => ({ value: b, label: b }))]} />
                        }
                      />
                      <div className="flex flex-col gap-2.5 px-3.5 py-3">
                        <Checkbox checked={autoSetupWorktrees} onChange={(checked) => {
                          setAutoSetupWorktrees(checked);
                          setAutoSetupTouched(true);
                        }} label="Automatically run Setup scripts when creating a new worktree" />
                        <Checkbox checked={waitForSetupBeforeAgent} onChange={(checked) => {
                          setWaitForSetupBeforeAgent(checked);
                          setWaitForSetupTouched(true);
                        }} disabled={!autoSetupWorktrees} label="Wait for Setup to finish before launching the agent (prevents missing dependency errors)" />
                        <Checkbox checked={openDefaultAgentOnWorktree} onChange={(checked) => {
                          setOpenDefaultAgentOnWorktree(checked);
                          setOpenDefaultAgentTouched(true);
                        }} label={<>Open a chat with this folder&apos;s default agent after creating a worktree</>} />
                      </div>
                    </List>
                  </Block>
                </>
              )}

              {/* Remove folder from workdesk */}
              {project && (
                <List>
                  <Item
                    title="Remove from workdesk"
                    meta={`Removes ${projectName} from this workdesk. Your files on disk stay untouched.`}
                    actions={
                      <Button tone="danger" leading={<Trash2 size={13} strokeWidth={1.75} />} onClick={() => void handleRemoveFolder()}>
                        {t.folder_remove_action}
                      </Button>
                    }
                  />
                </List>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-6">
              {/* Repo trust banner if repo scripts exist & aren't trusted yet */}
              {config && hasUntrustedScripts && (
                <Note
                  tone="warn"
                  action={
                    <Button
                      tone="primary"
                      leading={<ShieldCheck size={13} strokeWidth={1.75} />}
                      onClick={() => {
                        void confirmAndTrustRepoScripts(projectName, folderPath, config).then((updated) => {
                          if (updated) hydrateDraft(updated);
                        });
                      }}
                    >
                      Review &amp; Trust
                    </Button>
                  }
                >
                  <span className="font-medium">
                    Scripts loaded from{" "}
                    {config.repoConfigFormat ? formatRepoConfigLabel(config.repoConfigFormat) : "auto-detected project files"}
                  </span>{" "}
                  require your trust before running or customizing.
                </Note>
              )}

              {/* Declarative untracked file copy (.env*, .worktreeinclude) */}
              {effectiveIsGit && (
                <Block
                  title="Copy Untracked Files into New Worktrees"
                  hint="No bash boilerplate needed — matched files are copied safely without overwriting tracked files."
                >
                  <List>
                    <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-3">
                      {copyFiles.map((pattern) => (
                        <span key={pattern} className="st-token st-code">
                          {pattern}
                          <IconButton label={`Remove ${pattern}`} onClick={() => removeCopyPattern(pattern)}>
                            <X size={11} strokeWidth={1.75} />
                          </IconButton>
                        </span>
                      ))}
                      {copyFiles.length === 0 && <span className="tc-meta">None configured yet.</span>}
                    </div>
                    {detectedEnvSuggestions.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5">
                        <span className="tc-meta">Detected:</span>
                        {detectedEnvSuggestions.map((f) => (
                          <Button key={f} tone="quiet" onClick={() => addCopyPattern(f)}><span className="st-code">+ {f}</span></Button>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center gap-2 px-3.5 py-2.5">
                      <TextInput
                        size="sm"
                        value={newCopyPattern}
                        onChange={(e) => setNewCopyPattern(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addCopyPattern(newCopyPattern);
                          }
                        }}
                        aria-label="File or pattern to copy"
                        placeholder=".env.local, config/*.secret.json…"
                        className="tc-mono min-w-0 flex-1"
                      />
                      <Button leading={<Plus size={13} strokeWidth={1.75} />} onClick={() => addCopyPattern(newCopyPattern)} disabled={!newCopyPattern.trim()}>Add</Button>
                    </div>
                  </List>
                </Block>
              )}

              {/* Project Actions (Scripts) */}
              <Block
                title="Project Actions"
                count={scripts.length}
                hint={
                  <>
                    1-click actions for this folder &amp; its worktrees. Receives <code className="st-code">$FEYNEST_PORT</code> and{" "}
                    <code className="st-code">$FEYNEST_ROOT_PATH</code>.
                  </>
                }
                action={<Button leading={<Plus size={13} strokeWidth={1.75} />} onClick={addAction}>Add Action</Button>}
              >
                {/* Inline Add / Edit Script Editor */}
                {editingScript && (
                  <div className="st-list st-formcard">
                    <div className="st-form">
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5">
                        <TextInput
                          size="sm"
                          autoFocus
                          aria-label="Action name"
                          value={editingScript.name}
                          onChange={(e) => {
                            const name = e.target.value;
                            setEditingScript((prev) =>
                              prev ? { ...prev, name, kind: prev.isNew ? inferScriptKind(name, prev.command) : prev.kind } : null,
                            );
                          }}
                          placeholder="Action name (e.g. Dev, Setup, Test)"
                        />
                        <Dropdown label="Folder action kind" value={editingScript.kind} onChange={(kind) => {
                          setEditingScript((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  kind,
                                  runOnWorktreeCreate: kind === "setup" ? true : prev.runOnWorktreeCreate,
                                  waitBeforeAgent: kind === "setup" ? true : prev.waitBeforeAgent,
                                  runOnWorktreeArchive: kind === "archive" ? true : prev.runOnWorktreeArchive,
                                }
                              : null,
                          );
                        }} options={SCRIPT_KIND_OPTIONS} />
                      </div>
                      <TextInput
                        size="sm"
                        aria-label="Command"
                        value={editingScript.command}
                        onChange={(e) => setEditingScript((prev) => (prev ? { ...prev, command: e.target.value } : null))}
                        placeholder="Command (e.g. pnpm dev --port $FEYNEST_PORT)"
                        className="tc-mono"
                      />
                      <TextInput
                        size="sm"
                        aria-label="Preview URL (optional)"
                        value={editingScript.openBrowserUrl}
                        onChange={(e) => setEditingScript((prev) => (prev ? { ...prev, openBrowserUrl: e.target.value } : null))}
                        placeholder="Optional Preview URL (e.g. http://localhost:$FEYNEST_PORT)"
                        className="tc-mono"
                      />
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                        <Checkbox checked={editingScript.runOnWorktreeCreate} onChange={(checked) =>
                          setEditingScript((prev) =>
                            prev ? { ...prev, runOnWorktreeCreate: checked, waitBeforeAgent: checked ? true : prev.waitBeforeAgent } : null,
                          )} label="Auto on new worktree" />
                        {editingScript.runOnWorktreeCreate && (
                          <Checkbox checked={editingScript.waitBeforeAgent} onChange={(checked) =>
                            setEditingScript((prev) => (prev ? { ...prev, waitBeforeAgent: checked } : null))} label="Wait before agent starts" />
                        )}
                        <Checkbox checked={editingScript.runOnWorktreeArchive} onChange={(checked) =>
                          setEditingScript((prev) => (prev ? { ...prev, runOnWorktreeArchive: checked } : null))} label="Run on worktree archive" />
                      </div>
                    </div>
                    <div className="st-form-foot">
                      <Button tone="quiet" onClick={() => setEditingScript(null)}>Cancel</Button>
                      <Button tone="primary" leading={<Check size={13} strokeWidth={1.75} />} onClick={commitScriptDraft}>
                        {editingScript.isNew ? "Add Action" : "Update"}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Script List */}
                {scripts.length === 0 ? (
                  <Blank icon={Play} title="No actions configured for this folder yet.">
                    Add one above or import a detected preset below.
                  </Blank>
                ) : (
                  <List label="Project Actions">
                    {scripts.map((script) => (
                      <Item
                        key={script.id}
                        title={script.name}
                        chips={
                          <>
                            <StatusChip>{SCRIPT_KIND_OPTIONS.find((o) => o.value === script.kind)?.label ?? script.kind}</StatusChip>
                            {script.runOnWorktreeCreate && <StatusChip>Auto on worktree</StatusChip>}
                            {script.runOnWorktreeArchive && <StatusChip>Archive hook</StatusChip>}
                            {script.source === "detected" && <span className="tc-meta">auto-detected</span>}
                          </>
                        }
                        meta={<span className="st-code block truncate" title={script.command}>{script.command}</span>}
                        actions={
                          <>
                            {project && (
                              <IconButton label={`Run ${script.name}`} onClick={() => void runScriptPreview(script)}>
                                <Play size={13} strokeWidth={1.75} />
                              </IconButton>
                            )}
                            <Button
                              tone="quiet"
                              aria-label={`Edit ${script.name}`}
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
                            >
                              Edit
                            </Button>
                            <IconButton
                              label={`Delete ${script.name}`}
                              onClick={() => {
                                void ensureScriptsTrustedForEditing().then((ok) => {
                                  if (ok) deleteScript(script.id);
                                });
                              }}
                            >
                              <Trash2 size={13} strokeWidth={1.75} />
                            </IconButton>
                          </>
                        }
                      />
                    ))}
                  </List>
                )}

                {/* Quick Presets from repo auto-detection */}
                {detectedSuggestions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 px-1">
                    <span className="tc-meta">Quick presets:</span>
                    {detectedSuggestions.map((d) => (
                      <Button key={d.id} tone="quiet" onClick={() => importDetectedScript(d)}><span className="st-code">+ {d.name} ({d.command})</span></Button>
                    ))}
                  </div>
                )}
              </Block>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--divider)] px-6 py-3.5">
          <div className="flex items-center gap-2">
            {config?.hasLocalOverride && (
              <Button tone="quiet" size="md" leading={<RotateCcw size={13} strokeWidth={1.75} />} onClick={() => void handleReset()}>Reset overrides</Button>
            )}
            <Button
              size="md"
              leading={<Share2 size={13} strokeWidth={1.75} />}
              disabled={!hydrated || exporting || hasUntrustedScripts}
              onClick={() => void handleExportRepo()}
              title={
                hasUntrustedScripts
                  ? "Review & trust scripts before exporting to .feynest.json"
                  : "Write team-shareable config to .feynest.json in this folder"
              }
            >
              {exporting ? "Writing…" : "Save to .feynest.json"}
            </Button>
          </div>
          <div className="flex items-center gap-2">
            <Button tone="quiet" size="md" onClick={onClose}>Cancel</Button>
            <Button tone="primary" size="md" disabled={!hydrated || saving} onClick={() => void handleSave()}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </div>
    </Modal>
  );
}
