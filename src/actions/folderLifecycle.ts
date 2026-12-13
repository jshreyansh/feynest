import {
  allocateWorktreePort,
  normalizeFolderKey,
  resolvePreviewUrl,
  scriptRequiresTrust,
  type EffectiveFolderConfig,
  type FolderDefaultAgent,
  type FolderScript,
  type RepoConfigFormat,
} from "../../shared/folder-config";
import type { CustomAgentRecord } from "../../shared/custom-agents";
import type { HarnessProfile } from "../../shared/harness-profiles";
import type { ProjectData, WorktreeData } from "../types";
import { useFolderConfigStore } from "../stores/folderConfigStore";
import { useProjectStore } from "../stores/projectStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useWorkdeskViewStore } from "../stores/workdeskViewStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { createTerminalInScene, closeTerminalInScene } from "./terminalSceneActions";
import { addBrowserCardToScene } from "./sceneCardActions";
import { visibleCanvasCenter } from "./dockActions";
import { openFolderTool } from "./folderTools";
import { DOCK_ENTRIES, startWorker, type DockEntry, type WorkerFolder } from "../toolbar/dockEntries";
import { confirmAsync } from "../components/ui/confirmAsync";

export function formatRepoConfigLabel(format: RepoConfigFormat | null): string {
  switch (format) {
    case "feynest":
      return ".feynest.json";
    case "conductor":
      return "conductor.json";
    case "cursor":
      return ".cursor/worktrees.json";
    case "t3":
      return "t3.json";
    case "codex":
      return ".codex/environments/environment.toml";
    default:
      return "repository config";
  }
}

/** Resolve a FolderDefaultAgent into the concrete dockEntry / profile / customAgent to launch. */
export function resolveDefaultAgentLaunch(
  defaultAgent: FolderDefaultAgent | null,
): {
  label: string;
  entry: DockEntry;
  profile?: HarnessProfile;
  customAgent?: CustomAgentRecord;
} | null {
  if (!defaultAgent) return null;
  const agentEntries = DOCK_ENTRIES.filter((e) => e.group === "agents");
  if (defaultAgent.kind === "harness") {
    const entry = agentEntries.find((e) => e.terminalType === defaultAgent.harnessId);
    if (!entry) return null;
    const names: Record<string, string> = {
      claude: "Claude Code",
      codex: "Codex",
      antigravity: "Antigravity",
      opencode: "OpenCode",
    };
    return { label: names[defaultAgent.harnessId] ?? defaultAgent.harnessId, entry };
  }
  if (defaultAgent.kind === "profile") {
    const profile = useHarnessProfilesStore
      .getState()
      .profiles.find((p) => p.id === defaultAgent.profileId);
    if (!profile) return null;
    const entry = agentEntries.find((e) => e.terminalType === profile.harnessId);
    if (!entry) return null;
    return { label: profile.label, entry, profile };
  }
  if (defaultAgent.kind === "custom") {
    const customAgent = useCustomAgentsStore
      .getState()
      .agents.find((a) => a.id === defaultAgent.customAgentId);
    if (!customAgent) return null;
    const stub: DockEntry = {
      id: "shell",
      group: "agents",
      art: { icon: "" },
      label: () => customAgent.name,
      terminalType: "custom",
      create: () => null,
    };
    return { label: customAgent.name, entry: stub, customAgent };
  }
  return null;
}

/**
 * Prompt the user to trust ALL non-local scripts in this folder (never a subset
 * and never truncated), showing exact commands and automatic lifecycle hooks.
 */
export async function confirmAndTrustRepoScripts(
  projectName: string,
  folderPath: string,
  config: EffectiveFolderConfig,
): Promise<EffectiveFolderConfig | null> {
  if (config.repoScriptsTrusted || !config.repoScriptsHash) return config;
  const allGated = config.scripts.filter((s) => scriptRequiresTrust(s));
  if (allGated.length === 0) return config;
  const sourceLabel = config.repoConfigFormat
    ? formatRepoConfigLabel(config.repoConfigFormat)
    : "auto-detected project files (e.g. package.json)";
  const previewLines = allGated
    .map((s) => {
      const hooks: string[] = [];
      if (s.runOnWorktreeCreate) hooks.push("auto on worktree create");
      if (s.runOnWorktreeArchive) hooks.push("auto on worktree archive");
      const hookTag = hooks.length > 0 ? ` [${hooks.join(", ")}]` : "";
      return `• ${s.name}${hookTag}: ${s.command}`;
    })
    .join("\n");
  const ok = await confirmAsync({
    title: `Trust all ${allGated.length} script${allGated.length === 1 ? "" : "s"} in ${projectName}?`,
    body: `Approving grants trust to all ${allGated.length} command${allGated.length === 1 ? "" : "s"} from ${sourceLabel}:\n\n${previewLines}\n\nNote: trust covers the command list above — scripts can still invoke files or package lifecycle hooks inside this repository. Only trust repos you recognize. If any command, name, preview URL, or hook changes later, Feynest will ask again.`,
    confirmLabel: "Trust & Continue",
    cancelLabel: "Cancel",
    focusCancel: true,
  });
  if (!ok) return null;
  const res = await useFolderConfigStore.getState().trust(folderPath, config.repoScriptsHash);
  if (!res.ok) {
    useNotificationStore.getState().notify("error", res.error);
    return null;
  }
  return res.config;
}

/**
 * Run a folder action (`Dev`, `Test`, `Build`, `Setup`, etc.) inside a specific
 * worktree using a scoped shell terminal tile with deterministic `FEYNEST_PORT`.
 */
export async function runFolderScript(params: {
  project: ProjectData;
  worktree: WorktreeData;
  script: FolderScript;
}): Promise<string | null> {
  const { project, worktree, script } = params;
  const store = useFolderConfigStore.getState();
  let config = store.getCached(project.path) ?? (await store.load(project.path));
  if (!config) {
    useNotificationStore.getState().notify("error", "Could not load folder settings.");
    return null;
  }

  if (scriptRequiresTrust(script) && !config.repoScriptsTrusted) {
    const trusted = await confirmAndTrustRepoScripts(project.name, project.path, config);
    if (!trusted) return null;
    config = trusted;
  }

  const branchLabel = worktree.isPrimary ? project.name : `${project.name} · ${worktree.name}`;
  const title = `${script.name} — ${branchLabel}`;
  const created = createTerminalInScene({
    projectId: project.id,
    worktreeId: worktree.id,
    type: "shell",
    title,
    position: visibleCanvasCenter(),
    folderScript: {
      repoPath: project.path,
      scriptId: script.id,
      branch: worktree.name,
      isPrimary: worktree.isPrimary,
    },
  });

  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.setOpenNode({ kind: "terminal", id: created.id });
  }

  const port = allocateWorktreePort(project.path, worktree.path, worktree.isPrimary);
  useNotificationStore
    .getState()
    .notify("info", `Running "${script.name}" in ${branchLabel} (FEYNEST_PORT=${port})`);
  return created.id;
}

/** Open a worktree's preview URL (`http://localhost:<FEYNEST_PORT>`) directly in a Feynest Browser tile. */
export function openWorktreePreviewBrowser(params: {
  project: ProjectData;
  worktree: WorktreeData;
  urlTemplate?: string | null;
}): string {
  const { project, worktree, urlTemplate } = params;
  const port = allocateWorktreePort(project.path, worktree.path, worktree.isPrimary);
  const url =
    resolvePreviewUrl(urlTemplate, port) ?? `http://localhost:${port}`;
  const id = addBrowserCardToScene(visibleCanvasCenter(), url, "user");
  const view = useWorkdeskViewStore.getState();
  if (view.mode === "grid") {
    view.setOpenNode({ kind: "browser", id });
  }
  useNotificationStore.getState().notify("info", `Opened ${url} in Browser tile`);
  return id;
}

/**
 * Full Step B worktree creation lifecycle:
 *  1. Creates git worktree (optionally from `baseBranch`).
 *  2. Declaratively copies untracked `.env*` / `.worktreeinclude` files.
 *  3. Runs blocking `Setup` script (if configured & trusted, or after 1-click trust prompt)
 *     so the agent never starts before `pnpm install` finishes.
 *  4. Optionally launches the chosen agent (or the folder's default agent) straight into the new worktree.
 */
export async function createWorktreeWithLifecycle(params: {
  project: ProjectData;
  branch: string;
  baseBranch?: string | null;
  launchAgent?: {
    entry: DockEntry;
    profile?: HarnessProfile;
    customAgent?: CustomAgentRecord;
    accountId?: string;
  } | null;
  autoLaunchDefaultIfUnset?: boolean;
}): Promise<{ ok: boolean; worktree?: WorktreeData; error?: string }> {
  const { project, branch, baseBranch, launchAgent, autoLaunchDefaultIfUnset = true } = params;
  const trimmedBranch = branch.trim();
  if (!trimmedBranch) return { ok: false, error: "Branch name is required." };

  const store = useFolderConfigStore.getState();
  let config = await store.load(project.path, true);
  const effectiveBase =
    baseBranch !== undefined ? baseBranch : config?.baseBranch ?? null;

  const result = await window.feynest.project.createWorktree(project.path, trimmedBranch, {
    ...(effectiveBase ? { baseBranch: effectiveBase } : {}),
    copyFiles: true,
  });

  if (!result.ok) {
    useNotificationStore.getState().notify("error", result.error);
    return { ok: false, error: result.error };
  }

  useProjectStore.getState().syncWorktrees(project.path, result.worktrees);
  const refreshedProject = useProjectStore
    .getState()
    .projects.find((p) => p.id === project.id);
  const expectedNorm = normalizeFolderKey(result.path);
  const expectedDirSuffix = `/.worktrees/${trimmedBranch.replace(/[\\/]/g, "-")}`;
  const newWorktree = refreshedProject?.worktrees.find((w) => {
    const norm = normalizeFolderKey(w.path);
    return (
      norm === expectedNorm ||
      w.name === trimmedBranch ||
      norm.endsWith(expectedDirSuffix)
    );
  });

  const copiedSummary =
    result.copiedFiles && result.copiedFiles.length > 0
      ? ` · copied ${result.copiedFiles.length} file${result.copiedFiles.length === 1 ? "" : "s"} (${result.copiedFiles.slice(0, 3).join(", ")})`
      : "";
  const portSummary = result.port ? ` · port ${result.port}` : "";
  useNotificationStore
    .getState()
    .notify("info", `Worktree "${trimmedBranch}" ready${copiedSummary}${portSummary}`);

  if (result.copyWarnings && result.copyWarnings.length > 0) {
    useNotificationStore.getState().notify("warn", result.copyWarnings[0]);
  }

  // Handle auto-setup scripts (respecting trust + cancellable blocking waitBeforeAgent!)
  const setupScripts = result.setupScripts ?? [];
  if (setupScripts.length > 0 && newWorktree && config) {
    let trustedToRun = !result.setupRequiresTrust;
    if (!trustedToRun) {
      const trustedConfig = await confirmAndTrustRepoScripts(
        project.name,
        project.path,
        config,
      );
      if (trustedConfig) {
        config = trustedConfig;
        trustedToRun = true;
      } else {
        useNotificationStore
          .getState()
          .notify(
            "warn",
            `Worktree "${trimmedBranch}" was created without running setup (scripts not trusted). Start a chat manually when ready.`,
          );
        return { ok: true, worktree: newWorktree };
      }
    }

    if (trustedToRun) {
      for (const setupScript of setupScripts) {
        const shouldBlock =
          setupScript.waitBeforeAgent ?? config.waitForSetupBeforeAgent ?? true;
        if (shouldBlock && window.feynest.folderConfig?.runSetup) {
          const runId = `setup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
          const notifStore = useNotificationStore.getState();
          const progressToastId = notifStore.notify(
            "info",
            `Running setup "${setupScript.name}" in ${trimmedBranch}…`,
            undefined,
            "Worktree Setup",
            {
              sticky: true,
              actions: [
                {
                  label: "Cancel setup",
                  run: () => {
                    void window.feynest.folderConfig?.cancelSetup?.(runId);
                  },
                },
              ],
            },
          );
          let setupRes: Awaited<ReturnType<NonNullable<typeof window.feynest.folderConfig>["runSetup"]>>;
          try {
            setupRes = await window.feynest.folderConfig.runSetup({
              repoPath: project.path,
              worktreePath: newWorktree.path,
              branch: trimmedBranch,
              scriptId: setupScript.id,
              runId,
            });
          } catch (err) {
            setupRes = {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            };
          } finally {
            useNotificationStore.getState().dismiss(progressToastId);
          }

          if (!setupRes.ok) {
            useNotificationStore
              .getState()
              .notify("error", `Setup "${setupScript.name}" could not run: ${setupRes.error}`);
            createTerminalInScene({
              projectId: project.id,
              worktreeId: newWorktree.id,
              type: "shell",
              title: `Setup error — ${trimmedBranch}`,
              position: visibleCanvasCenter(),
            });
            return { ok: true, worktree: newWorktree };
          } else if (setupRes.result.cancelled) {
            useNotificationStore
              .getState()
              .notify("warn", `Setup "${setupScript.name}" was cancelled. Worktree "${trimmedBranch}" is ready to inspect.`);
            return { ok: true, worktree: newWorktree };
          } else if (!setupRes.result.ok) {
            const detail =
              setupRes.result.stderrTail.split("\n").slice(-2).join(" ").trim() ||
              `exit code ${setupRes.result.exitCode ?? "?"}`;
            useNotificationStore
              .getState()
              .notify("warn", `Setup "${setupScript.name}" failed (${detail})`);
            // Open an interactive shell terminal so the user can inspect/fix immediately
            createTerminalInScene({
              projectId: project.id,
              worktreeId: newWorktree.id,
              type: "shell",
              title: `Setup failed — ${trimmedBranch}`,
              position: visibleCanvasCenter(),
            });
            return { ok: true, worktree: newWorktree };
          } else {
            const secs = (setupRes.result.durationMs / 1000).toFixed(1);
            useNotificationStore
              .getState()
              .notify("info", `Setup "${setupScript.name}" finished in ${secs}s`);
          }
        } else {
          // Non-blocking setup: launch inside its own visible shell tile
          await runFolderScript({
            project: refreshedProject ?? project,
            worktree: newWorktree,
            script: setupScript,
          });
        }
      }
    }
  }

  // Launch chosen agent or folder's default agent into the ready worktree
  if (newWorktree) {
    const where: WorkerFolder = {
      projectId: project.id,
      worktreeId: newWorktree.id,
      label: `${project.name} · ${newWorktree.name}`,
    };
    if (launchAgent) {
      startWorker(
        launchAgent.entry,
        where,
        launchAgent.profile,
        launchAgent.customAgent,
        launchAgent.accountId,
      );
    } else if (autoLaunchDefaultIfUnset && config?.openDefaultAgentOnWorktree) {
      const def = resolveDefaultAgentLaunch(config.defaultAgent);
      if (def) {
        startWorker(def.entry, where, def.profile, def.customAgent);
      }
    }
  }

  return { ok: true, worktree: newWorktree };
}

/** Merge a worktree's branch back into the primary checkout with safety checks. */
export async function mergeWorktreeWithConfirm(params: {
  project: ProjectData;
  worktree: WorktreeData;
}): Promise<boolean> {
  const { project, worktree } = params;
  if (worktree.isPrimary) return false;
  const api = window.feynest.project;
  if (!api.mergeWorktree) return false;

  const summary = api.worktreeSummary
    ? await api.worktreeSummary(project.path, worktree.path).catch(() => null)
    : null;

  // Always show & verify the REAL live primary checkout branch (never the configured baseBranch).
  const target = summary?.primaryBranch ?? null;
  if (!target) {
    useNotificationStore
      .getState()
      .notify(
        "error",
        `Primary folder "${project.name}" is on a detached HEAD or unreadable. Check out a target branch in "${project.name}" before merging.`,
      );
    return false;
  }

  const branchName = summary?.branch && summary.branch !== "HEAD" ? summary.branch : worktree.name;
  const details: string[] = [];
  if (summary && summary.ahead > 0 && summary.baseBranch === target) {
    details.push(`${summary.ahead} commit${summary.ahead === 1 ? "" : "s"} ahead of ${target}`);
  }
  if (summary && summary.dirtyCount > 0) {
    useNotificationStore
      .getState()
      .notify(
        "warn",
        `"${branchName}" has ${summary.dirtyCount} uncommitted change${summary.dirtyCount === 1 ? "" : "s"}. Commit or stash before merging.`,
      );
    openFolderTool({ kind: "changes", path: worktree.path });
    return false;
  }

  const ok = await confirmAsync({
    title: `Merge "${branchName}" into ${target}?`,
    body:
      details.length > 0
        ? `${details.join(" · ")}. This runs \`git merge --no-edit ${branchName}\` in ${project.name} (currently checked out on ${target}).`
        : `This runs \`git merge --no-edit ${branchName}\` into branch "${target}" in your primary ${project.name} folder.`,
    confirmLabel: `Merge into ${target}`,
    cancelLabel: "Cancel",
  });
  if (!ok) return false;

  const res = await api.mergeWorktree(project.path, worktree.path, target);
  if (res.ok) {
    useNotificationStore
      .getState()
      .notify("info", `Merged "${res.branch}" into ${res.targetBranch}`);
    window.dispatchEvent(new CustomEvent("feynest:git-changed", { detail: { path: project.path } }));
    return true;
  }

  useNotificationStore
    .getState()
    .notify("error", res.error ?? `Failed to merge "${worktree.name}"`);
  if (res.conflicts && res.conflicts.length > 0) {
    openFolderTool({ kind: "changes", path: project.path });
  }
  return false;
}

/** Archive & remove a worktree safely (runs trusted archive script + closes terminals if confirmed). */
export async function removeWorktreeWithLifecycle(params: {
  project: ProjectData;
  worktree: WorktreeData;
}): Promise<boolean> {
  const { project, worktree } = params;
  if (worktree.isPrimary) return false;

  const store = useFolderConfigStore.getState();
  const config = store.getCached(project.path) ?? (await store.load(project.path));
  const archiveScripts = (config?.scripts ?? []).filter((s) => s.runOnWorktreeArchive);
  const summary = window.feynest.project.worktreeSummary
    ? await window.feynest.project.worktreeSummary(project.path, worktree.path).catch(() => null)
    : null;

  const activeTerminals = worktree.terminals.filter((t) => !t.stashed);
  const warnings: string[] = [];
  if (activeTerminals.length > 0) {
    warnings.push(
      `${activeTerminals.length} open chat/terminal${activeTerminals.length === 1 ? "" : "s"} in this worktree will be closed.`,
    );
  }
  if (summary && summary.dirtyCount > 0) {
    warnings.push(
      `${summary.dirtyCount} uncommitted change${summary.dirtyCount === 1 ? "" : "s"} will be permanently discarded.`,
    );
  }
  if (archiveScripts.length > 0) {
    warnings.push(
      `Archive teardown (${archiveScripts.map((s) => s.name).join(", ")}) will run first.`,
    );
  }

  const dirty = (summary?.dirtyCount ?? 0) > 0;
  const ok = await confirmAsync({
    title: `Remove worktree "${worktree.name}"?`,
    body:
      warnings.length > 0
        ? warnings.join("\n\n")
        : `Deletes the worktree directory at ${worktree.path}. Your branch commits remain in git history.`,
    confirmLabel: dirty ? "Discard & Remove" : "Remove Worktree",
    confirmTone: "danger",
    focusCancel: true,
  });
  if (!ok) return false;

  // Do NOT close terminals before git worktree removal succeeds; if git refuses or
  // the user cancels force-removal, existing chats remain untouched.
  const closeWorktreeTerminals = async () => {
    for (const term of activeTerminals) {
      await closeTerminalInScene(project.id, worktree.id, term.id);
    }
  };

  const res = await window.feynest.project.removeWorktree(
    project.path,
    worktree.path,
    dirty,
    { runArchive: true, deleteBranch: false },
  );
  if (!res.ok) {
    // Offer forced removal if git refused due to untracked files not caught earlier
    if (!dirty && /contains modified or untracked files|--force/i.test(res.error)) {
      const forceOk = await confirmAsync({
        title: `Force remove "${worktree.name}"?`,
        body: `Git reported untracked or modified files in this worktree.\n\n${res.error}`,
        confirmLabel: "Force Remove",
        confirmTone: "danger",
        focusCancel: true,
      });
      if (!forceOk) return false;
      const forced = await window.feynest.project.removeWorktree(
        project.path,
        worktree.path,
        true,
        { runArchive: true, deleteBranch: false },
      );
      if (!forced.ok) {
        useNotificationStore.getState().notify("error", forced.error);
        return false;
      }
      await closeWorktreeTerminals();
      useProjectStore.getState().syncWorktrees(project.path, forced.worktrees);
      if (forced.archiveWarnings && forced.archiveWarnings.length > 0) {
        useNotificationStore.getState().notify("warn", forced.archiveWarnings[0]);
      }
      useNotificationStore.getState().notify("info", `Removed worktree "${worktree.name}"`);
      return true;
    }
    useNotificationStore.getState().notify("error", res.error);
    return false;
  }

  await closeWorktreeTerminals();
  useProjectStore.getState().syncWorktrees(project.path, res.worktrees);
  if (res.archiveWarnings && res.archiveWarnings.length > 0) {
    useNotificationStore.getState().notify("warn", res.archiveWarnings[0]);
  }
  useNotificationStore
    .getState()
    .notify(
      "info",
      res.archiveRan
        ? `Archived & removed worktree "${worktree.name}"`
        : `Removed worktree "${worktree.name}"`,
    );
  return true;
}
