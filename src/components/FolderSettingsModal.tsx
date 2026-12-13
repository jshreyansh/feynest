import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Play,
  Plus,
  RotateCcw,
  Share2,
  ShieldCheck,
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
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import {
  confirmAndTrustRepoScripts,
  formatRepoConfigLabel,
  runFolderScript,
} from "../actions/folderLifecycle";
import { confirmAsync } from "./ui/confirmAsync";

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
        bg: "color-mix(in srgb, var(--amber) 14%, transparent)",
        color: "var(--amber)",
      };
    case "dev":
      return {
        bg: "color-mix(in srgb, var(--green) 14%, transparent)",
        color: "var(--green)",
      };
    case "archive":
      return {
        bg: "color-mix(in srgb, var(--red) 14%, transparent)",
        color: "var(--red)",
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
  useBodyScrollLock(true);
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
    if (isGit && window.feynest?.git?.branches) {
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
  }, [folderPath, isGit, load]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editingScript) {
          setEditingScript(null);
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingScript, onClose]);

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

  return createPortal(
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center p-4"
      style={{ background: "rgba(10, 9, 8, 0.72)", backdropFilter: "blur(6px)" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Folder Settings — ${projectName}`}
        className="flex max-h-[86vh] w-full max-w-[680px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] shadow-2xl"
        style={{ background: "var(--surface)" }}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <span
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--border)]"
              style={{
                background: "color-mix(in srgb, var(--amber) 10%, transparent)",
                color: "var(--amber)",
              }}
            >
              {isGit ? <FolderGit2 size={18} /> : <FolderOpen size={18} />}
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
            className="tc-sq-sm inline-flex h-7 w-7 shrink-0 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <X size={15} />
          </button>
        </div>

        {/* Tabs + Provenance bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-6 py-2.5">
          <div className="tc-seg">
            <button
              type="button"
              aria-pressed={tab === "defaults"}
              onClick={() => setTab("defaults")}
            >
              Defaults
            </button>
            <button
              type="button"
              aria-pressed={tab === "scripts"}
              onClick={() => setTab("scripts")}
            >
              Actions &amp; Worktrees
              {scripts.length > 0 && (
                <span className="ml-1.5 text-[11px] opacity-70">{scripts.length}</span>
              )}
            </button>
          </div>
          <span className="tc-mono rounded-full border border-[var(--border)] px-2.5 py-0.5 text-[11px] text-[var(--text-muted)]">
            {provenanceLabel}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {tab === "defaults" ? (
            <div className="flex flex-col gap-5">
              {/* Default Agent / Profile */}
              <div className="flex flex-col gap-1.5">
                <label className="text-[12.5px] font-medium text-[var(--text-primary)]">
                  Default Agent or Profile
                </label>
                <select
                  value={defaultAgentValue}
                  onChange={(e) => {
                    setDefaultAgentValue(e.target.value);
                    setDefaultAgentTouched(true);
                  }}
                  className="tc-sq-ctl h-9 w-full border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                >
                  <option value="">Use global default (no folder override)</option>
                  <optgroup label="Built-in Agents">
                    <option value="harness:claude">Claude Code</option>
                    <option value="harness:codex">Codex</option>
                    <option value="harness:antigravity">Antigravity</option>
                    <option value="harness:opencode">OpenCode</option>
                  </optgroup>
                  {enabledProfiles.length > 0 && (
                    <optgroup label="Named Harness Profiles">
                      {enabledProfiles.map((p) => (
                        <option key={p.id} value={`profile:${p.id}`}>
                          {p.label} ({p.harnessId})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {enabledCustomAgents.length > 0 && (
                    <optgroup label="ACP & Custom CLIs">
                      {enabledCustomAgents.map((a) => (
                        <option key={a.id} value={`custom:${a.id}`}>
                          {a.name} ({a.protocol.toUpperCase()})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <p className="text-[11.5px] text-[var(--text-muted)]">
                  Highlighted at the top of this folder&apos;s + menu and auto-launched in new worktrees.
                </p>
              </div>

              {/* Per-Folder Sign-in Accounts (Unified with T-105) */}
              {(claudeAccounts.length > 1 || codexAccounts.length > 1) && (
                <div className="rounded-xl border border-[var(--border)] p-4">
                  <div className="mb-2.5 text-[12.5px] font-medium text-[var(--text-primary)]">
                    Default Sign-in Accounts for This Folder
                  </div>
                  <div className="flex flex-col gap-2.5">
                    {claudeAccounts.length > 1 && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[var(--text-secondary)]">Claude Code</span>
                        <select
                          value={currentFolderAccounts.claude ?? ""}
                          onChange={(e) => {
                            void setFolderAccountDefault(
                              folderPath,
                              "claude",
                              e.target.value || null,
                            );
                          }}
                          className="tc-sq-ctl h-8 min-w-[200px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] text-[var(--text-primary)]"
                        >
                          <option value="">Use global Claude default</option>
                          {claudeAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label} {a.email ? `(${a.email})` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    {codexAccounts.length > 1 && (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[12px] text-[var(--text-secondary)]">Codex</span>
                        <select
                          value={currentFolderAccounts.codex ?? ""}
                          onChange={(e) => {
                            void setFolderAccountDefault(
                              folderPath,
                              "codex",
                              e.target.value || null,
                            );
                          }}
                          className="tc-sq-ctl h-8 min-w-[200px] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] text-[var(--text-primary)]"
                        >
                          <option value="">Use global Codex default</option>
                          {codexAccounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.label} {a.email ? `(${a.email})` : ""}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Workspace Mode & Base Branch (Git repos) */}
              {isGit && (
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
                            workspaceMode === "local" ? "var(--amber)" : "var(--border)",
                          background:
                            workspaceMode === "local"
                              ? "color-mix(in srgb, var(--amber) 8%, transparent)"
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
                            workspaceMode === "worktree" ? "var(--amber)" : "var(--border)",
                          background:
                            workspaceMode === "worktree"
                              ? "color-mix(in srgb, var(--amber) 8%, transparent)"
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
                    <select
                      value={baseBranch}
                      onChange={(e) => {
                        setBaseBranch(e.target.value);
                        setBaseBranchTouched(true);
                      }}
                      className="tc-sq-ctl h-9 w-full border border-[var(--border)] bg-[var(--bg)] px-3 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                    >
                      <option value="">Current HEAD branch</option>
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Worktree automation checkboxes */}
                  <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border)] p-4">
                    <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                      Worktree Lifecycle
                    </div>
                    <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={autoSetupWorktrees}
                        onChange={(e) => {
                          setAutoSetupWorktrees(e.target.checked);
                          setAutoSetupTouched(true);
                        }}
                        className="mt-0.5 accent-[var(--amber)]"
                      />
                      <span>Automatically run Setup scripts when creating a new worktree</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={waitForSetupBeforeAgent}
                        onChange={(e) => {
                          setWaitForSetupBeforeAgent(e.target.checked);
                          setWaitForSetupTouched(true);
                        }}
                        disabled={!autoSetupWorktrees}
                        className="mt-0.5 accent-[var(--amber)] disabled:opacity-40"
                      />
                      <span>
                        Wait for Setup to finish before launching the agent (prevents missing dependency errors)
                      </span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 text-[12.5px] text-[var(--text-secondary)]">
                      <input
                        type="checkbox"
                        checked={openDefaultAgentOnWorktree}
                        onChange={(e) => {
                          setOpenDefaultAgentOnWorktree(e.target.checked);
                          setOpenDefaultAgentTouched(true);
                        }}
                        className="mt-0.5 accent-[var(--amber)]"
                      />
                      <span>Open a chat with this folder&apos;s default agent after creating a worktree</span>
                    </label>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="flex flex-col gap-5">
              {/* Repo trust banner if repo scripts exist & aren't trusted yet */}
              {config && config.repoScriptsHash && !config.repoScriptsTrusted && (
                <div
                  className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3"
                  style={{
                    borderColor: "color-mix(in srgb, var(--amber) 40%, transparent)",
                    background: "color-mix(in srgb, var(--amber) 8%, transparent)",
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
                    className="tc-sq-ctl inline-flex h-7 shrink-0 items-center gap-1.5 px-2.5 text-[12px] font-medium"
                    style={{ background: "var(--amber)", color: "var(--bg)" }}
                  >
                    <ShieldCheck size={13} /> Review &amp; Trust
                  </button>
                </div>
              )}

              {/* Declarative untracked file copy (.env*, .worktreeinclude) */}
              {isGit && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--border)] p-4">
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
                        className="tc-mono inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-0.5 text-[11.5px] text-[var(--text-primary)]"
                      >
                        {pattern}
                        <button
                          type="button"
                          onClick={() => removeCopyPattern(pattern)}
                          aria-label={`Remove ${pattern}`}
                          className="text-[var(--text-muted)] hover:text-[var(--red)]"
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
                          className="tc-mono rounded-md border border-dashed border-[var(--border-hover)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--amber)] hover:text-[var(--text-primary)]"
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
                      className="tc-mono tc-sq-ctl h-8 flex-1 border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                    />
                    <button
                      type="button"
                      onClick={() => addCopyPattern(newCopyPattern)}
                      disabled={!newCopyPattern.trim()}
                      className="tc-sq-ctl inline-flex h-8 items-center gap-1 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-40"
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
                    className="tc-sq-ctl inline-flex h-7 shrink-0 items-center gap-1 border border-[var(--border)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                  >
                    <Plus size={12} /> Add Action
                  </button>
                </div>

                {/* Inline Add / Edit Script Editor */}
                {editingScript && (
                  <div
                    className="flex flex-col gap-3 rounded-xl border p-4"
                    style={{
                      borderColor: "color-mix(in srgb, var(--amber) 45%, transparent)",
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
                        className="tc-sq-ctl h-8 border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12.5px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                      />
                      <select
                        value={editingScript.kind}
                        onChange={(e) => {
                          const kind = e.target.value as FolderScriptKind;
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
                        }}
                        className="tc-sq-ctl h-8 border border-[var(--border)] bg-[var(--surface)] px-2 text-[12px] text-[var(--text-primary)]"
                      >
                        {SCRIPT_KIND_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      value={editingScript.command}
                      onChange={(e) =>
                        setEditingScript((prev) =>
                          prev ? { ...prev, command: e.target.value } : null,
                        )
                      }
                      placeholder="Command (e.g. pnpm dev --port $FEYNEST_PORT)"
                      className="tc-mono tc-sq-ctl h-8 border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                    />
                    <input
                      value={editingScript.openBrowserUrl}
                      onChange={(e) =>
                        setEditingScript((prev) =>
                          prev ? { ...prev, openBrowserUrl: e.target.value } : null,
                        )
                      }
                      placeholder="Optional Preview URL (e.g. http://localhost:$FEYNEST_PORT)"
                      className="tc-mono tc-sq-ctl h-8 border border-[var(--border)] bg-[var(--surface)] px-2.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--amber)]"
                    />
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] text-[var(--text-secondary)]">
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={editingScript.runOnWorktreeCreate}
                          onChange={(e) =>
                            setEditingScript((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    runOnWorktreeCreate: e.target.checked,
                                    waitBeforeAgent: e.target.checked
                                      ? true
                                      : prev.waitBeforeAgent,
                                  }
                                : null,
                            )
                          }
                          className="accent-[var(--amber)]"
                        />
                        Auto on new worktree
                      </label>
                      {editingScript.runOnWorktreeCreate && (
                        <label className="flex cursor-pointer items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={editingScript.waitBeforeAgent}
                            onChange={(e) =>
                              setEditingScript((prev) =>
                                prev ? { ...prev, waitBeforeAgent: e.target.checked } : null,
                              )
                            }
                            className="accent-[var(--amber)]"
                          />
                          Wait before agent starts
                        </label>
                      )}
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={editingScript.runOnWorktreeArchive}
                          onChange={(e) =>
                            setEditingScript((prev) =>
                              prev ? { ...prev, runOnWorktreeArchive: e.target.checked } : null,
                            )
                          }
                          className="accent-[var(--amber)]"
                        />
                        Run on worktree archive
                      </label>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingScript(null)}
                        className="tc-sq-ctl h-7 px-2.5 text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={commitScriptDraft}
                        className="tc-sq-ctl inline-flex h-7 items-center gap-1 px-3 text-[12px] font-medium"
                        style={{ background: "var(--text-primary)", color: "var(--bg)" }}
                      >
                        <Check size={12} /> {editingScript.isNew ? "Add Action" : "Update"}
                      </button>
                    </div>
                  </div>
                )}

                {/* Script List */}
                <div className="flex flex-col divide-y divide-[var(--border)] overflow-hidden rounded-xl border border-[var(--border)]">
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
                          className="flex items-center justify-between gap-3 px-3.5 py-2.5 hover:bg-[color-mix(in_srgb,var(--surface-hover)_50%,transparent)]"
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
                                <span className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
                                  Auto on worktree
                                </span>
                              )}
                              {script.runOnWorktreeArchive && (
                                <span className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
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
                                className="tc-sq-sm inline-flex h-7 w-7 items-center justify-center text-[var(--green)] hover:bg-[var(--surface-hover)]"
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
                              className="tc-sq-sm h-7 px-2 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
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
                              className="tc-sq-sm inline-flex h-7 w-7 items-center justify-center text-[var(--text-muted)] hover:bg-[var(--red-soft)] hover:text-[var(--red)]"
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
                        className="tc-mono rounded-md border border-dashed border-[var(--border-hover)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)] hover:border-[var(--amber)] hover:text-[var(--text-primary)]"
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-6 py-3.5">
          <div className="flex items-center gap-2">
            {config?.hasLocalOverride && (
              <button
                type="button"
                onClick={() => void handleReset()}
                className="tc-sq-ctl inline-flex h-8 items-center gap-1.5 px-2.5 text-[12px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              >
                <RotateCcw size={12} /> Reset overrides
              </button>
            )}
            <button
              type="button"
              disabled={!hydrated || exporting || hasUntrustedScripts}
              onClick={() => void handleExportRepo()}
              className="tc-sq-ctl inline-flex h-8 items-center gap-1.5 border border-[var(--border)] px-2.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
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
              className="tc-sq-ctl h-8 px-3 text-[12.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!hydrated || saving}
              onClick={() => void handleSave()}
              className="tc-sq-ctl h-8 px-4 text-[12.5px] font-medium disabled:opacity-50"
              style={{ background: "var(--text-primary)", color: "var(--bg)" }}
            >
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
