import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import {
  builtinOverlapForRegistryId,
  selectAcpDistribution,
  splitArgString,
  type AcpRegistryAgent,
  type CustomAgentProtocol,
} from "../../shared/custom-agents";
import { useAgentAvailabilityStore } from "../stores/agentAvailabilityStore";
import { useCustomAgentsStore, selectEnabledCustomAgents } from "../stores/customAgentsStore";
import { addProjectFromDirectoryPath } from "../canvas/sceneCommands";
import { useProjectStore } from "../stores/projectStore";
import { usePreferencesStore } from "../stores/preferencesStore";
import { useNotificationStore } from "../stores/notificationStore";
import { useChatDockStore } from "../stores/chatDockStore";
import {
  SPOTLIGHT_TOUR_HINT_ID,
  useOnboardingStore,
  type OnboardingFolderKind,
} from "../stores/onboardingStore";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { skipManager, startManager } from "../actions/managerSeat";
import { useT } from "../i18n/useT";
import { displayFolderPath } from "./RightPanel/panelProject";
import {
  Button,
  Field,
  SearchInput,
  Segmented,
  StatusChip,
  Switch,
  TextInput,
} from "./ui/parts";
import { PebbleIcon } from "../icons/pebbles/PebbleIcon";
import "../board/board.css";
import type { TerminalType } from "../types";
import claudeIcon from "../assets/dock-icons/terminal-claude.png";
import codexIcon from "../assets/dock-icons/codex.png";
import antigravityIcon from "../assets/dock-icons/antigravity.png";
import opencodeIcon from "../assets/dock-icons/opencode.png";
import feynestMark from "../assets/feynest-mark.png";

/**
 * First-run setup (v2, locked onboarding blueprint v10):
 *
 * Strictly 2 steps, zero upfront persona quiz, zero echo screens:
 *  - Step 1 of 2 (Your Agent):
 *      • Live PATH + pre-flight auth scan (invalidates shell env cache on re-scan).
 *      • 1+ agents detected → shows ONLY detected agents (no cross-selling missing CLIs),
 *        auto-seats the best ready Manager, offers inline 1-click Sign in for logged-out
 *        CLIs, a quiet "Terminals only" switch, and a collapsed "Advanced: ACP Registry
 *        or Custom CLI" disclosure.
 *      • 0 agents detected → immediately shows the 4 built-in installers with copyable
 *        commands + live 2s background polling + collapsed Advanced ACP/Custom CLI
 *        disclosure + "Continue with terminals only" escape hatch.
 *  - Step 2 of 2 (Your First Folder):
 *      • Single-folder start with two equal choices: "Choose a folder…" or
 *        "Try Feynest Starter" (pre-built ~/Feynest Starter template).
 *      • Explicit pre-trust consent switch for Claude / Codex.
 *      • Finishing closes the modal, seats the Manager, sets folder-aware Magic First
 *        Prompts, and immediately starts the 9-stop Spotlight Tour.
 *
 * Once-only persistence: `onboardingDismissed` flips true ONLY on complete or explicit
 * skip (never on mount or mid-flow quit), paired with `projects.length === 0`, so
 * returning users upgrading/reinstalling the DMG never replay onboarding.
 */

const STEP_COUNT = 2;

type Step = 0 | 1;
type BuiltinAgentId = Extract<
  TerminalType,
  "claude" | "codex" | "antigravity" | "opencode"
>;

interface SelectedManager {
  kind: "builtin" | "custom";
  id: string;
  label: string;
  icon?: string;
  opaque?: boolean;
  /** Registry icons are monochrome SVGs: painted as a mask in the text colour. */
  monoIcon?: boolean;
  /** Custom agents: "ACP" chat or a plain terminal "CLI". */
  protocolLabel?: string;
}

interface PickedFolder {
  path: string;
  name: string;
  kind: OnboardingFolderKind;
  isStarter: boolean;
  hasGit?: boolean;
  hasPackageJson?: boolean;
}

/** Files `createStarter` always writes (asserted in tests/onboarding-overhaul.test.ts). */

interface AuthStatusInfo {
  status: "checking" | "ready" | "needs_signin" | "unknown";
  email?: string;
  detail?: string;
}

interface BuiltinAgentMeta {
  id: BuiltinAgentId;
  name: string;
  vendor: string;
  icon: string;
  opaque?: boolean;
  installCmd: string;
  installUrl: string;
  supportsGuidedLogin: boolean;
  /** Shown when the CLI is installed but signed out and has no guided login. */
  signInCmd?: string;
}

const BUILTIN_AGENTS: readonly BuiltinAgentMeta[] = [
  {
    id: "claude",
    name: "Claude Code",
    vendor: "Anthropic",
    icon: claudeIcon,
    installCmd: "curl -fsSL https://claude.ai/install.sh | bash",
    installUrl: "https://docs.anthropic.com/en/docs/claude-code/overview",
    supportsGuidedLogin: true,
  },
  {
    id: "codex",
    name: "Codex",
    vendor: "OpenAI",
    icon: codexIcon,
    installCmd: "npm install -g @openai/codex",
    installUrl: "https://github.com/openai/codex",
    supportsGuidedLogin: true,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    vendor: "Google",
    icon: antigravityIcon,
    installCmd: "brew install --cask antigravity",
    installUrl: "https://antigravity.google",
    supportsGuidedLogin: true,
  },
  {
    id: "opencode",
    name: "OpenCode",
    vendor: "Open source",
    icon: opencodeIcon,
    opaque: true,
    installCmd: "curl -fsSL https://opencode.ai/install | bash",
    installUrl: "https://opencode.ai",
    supportsGuidedLogin: false,
    signInCmd: "opencode auth login",
  },
];

function folderKindBadge(kind: OnboardingFolderKind): string {
  if (kind === "starter") return "Starter workspace";
  if (kind === "code") return "Code project";
  return "Mac folder";
}

export function OnboardingModal() {
  const t = useT();
  const dismissed = usePreferencesStore((s) => s.onboardingDismissed);
  const setDismissed = usePreferencesStore((s) => s.setOnboardingDismissed);
  const cliCommands = usePreferencesStore((s) => s.cliCommands);
  const notify = useNotificationStore((s) => s.notify);

  const replayOpen = useOnboardingStore((s) => s.modalReplayOpen);
  const closeReplay = useOnboardingStore((s) => s.closeModalReplay);

  // Latched on mount for first-run so adding a project mid-flow never tears
  // down the modal prematurely. Also opens on explicit replay via Command Palette.
  const [firstRunOpen, setFirstRunOpen] = useState(
    () => !dismissed && useProjectStore.getState().projects.length === 0,
  );
  const open = firstRunOpen || replayOpen;

  const [step, setStep] = useState<Step>(0);
  const [scanning, setScanning] = useState(false);
  const [authById, setAuthById] = useState<Record<string, AuthStatusInfo>>({});
  const [signingInId, setSigningInId] = useState<string | null>(null);
  const [terminalsOnly, setTerminalsOnly] = useState(false);
  const [selectedManagerId, setSelectedManagerId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Step 1 has two views: the detected agents (or installers), and a roomy
  // "Connect an agent" view for the ACP Registry and custom commands.
  const [view, setView] = useState<"agents" | "connect">("agents");
  /** The agent that was just connected: its card lands with a brief glow. */
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [installingRegistryId, setInstallingRegistryId] = useState<string | null>(null);
  const [registryQuery, setRegistryQuery] = useState("");
  const [registryInstallError, setRegistryInstallError] = useState<string | null>(null);
  const [customName, setCustomName] = useState("");
  const [customCommand, setCustomCommand] = useState("");
  const [customProtocol, setCustomProtocol] = useState<CustomAgentProtocol>("pty-only");
  const [customError, setCustomError] = useState<string | null>(null);
  const [customSaving, setCustomSaving] = useState(false);
  /** One quiet confirmation line after a registry/custom agent is added. */
  const [advancedNotice, setAdvancedNotice] = useState<string | null>(null);

  // Step 2: single first folder + explicit pre-trust toggle
  const [folder, setFolder] = useState<PickedFolder | null>(null);
  const [preTrustConsent, setPreTrustConsent] = useState(true);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  const availability = useAgentAvailabilityStore((s) => s.byId);
  const loadAvailability = useAgentAvailabilityStore((s) => s.load);
  const customAgents = useCustomAgentsStore((s) => s.agents);
  const registry = useCustomAgentsStore((s) => s.registry);
  const registryLoading = useCustomAgentsStore((s) => s.registryLoading);
  const registryError = useCustomAgentsStore((s) => s.registryError);
  const platformTarget = useCustomAgentsStore((s) => s.platformTarget);
  const runners = useCustomAgentsStore((s) => s.runners);
  const loadCustomAgents = useCustomAgentsStore((s) => s.load);
  const fetchRegistry = useCustomAgentsStore((s) => s.fetchRegistry);
  const installFromRegistry = useCustomAgentsStore((s) => s.installFromRegistry);
  const saveCustomAgent = useCustomAgentsStore((s) => s.saveAgent);

  const closedRef = useRef(false);

  // Reset local state whenever the modal opens fresh (first run or replay), so a
  // replay never starts on Step 1 with a stale folder or a half-filled form.
  useEffect(() => {
    if (open) {
      closedRef.current = false;
      setStep(0);
      setFolder(null);
      setTerminalsOnly(false);
      setView("agents");
      setJustAddedId(null);
      setAdvancedNotice(null);
      setCustomError(null);
      setRegistryInstallError(null);
      setRegistryQuery("");
    }
  }, [open]);

  useBodyScrollLock(open);

  const commandOverrides = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [id, cfg] of Object.entries(cliCommands)) {
      if (cfg?.command) out[id] = cfg.command;
    }
    return out;
  }, [cliCommands]);

  const installedBuiltins = useMemo(
    () => BUILTIN_AGENTS.filter((a) => availability[a.id]?.installed === true),
    [availability],
  );
  const enabledCustoms = useMemo(
    () => selectEnabledCustomAgents(customAgents),
    [customAgents],
  );

  const detectionResolved = useMemo(
    () => BUILTIN_AGENTS.every((a) => availability[a.id] !== undefined),
    [availability],
  );

  const availableManagers = useMemo<SelectedManager[]>(() => {
    const list: SelectedManager[] = installedBuiltins.map((a) => ({
      kind: "builtin",
      id: a.id,
      label: a.name,
      icon: a.icon,
      opaque: a.opaque,
    }));
    for (const ca of enabledCustoms) {
      list.push({
        kind: "custom",
        id: ca.id,
        label: ca.name,
        icon: ca.iconUrl || undefined,
        monoIcon: Boolean(ca.iconUrl),
        protocolLabel: ca.protocol === "acp" ? "ACP" : "CLI",
      });
    }
    return list;
  }, [installedBuiltins, enabledCustoms]);

  const zeroAgentsDetected = detectionResolved && availableManagers.length === 0;

  const checkAuthForInstalled = useCallback(
    async (ids: string[]) => {
      const api = window.feynest?.onboarding;
      if (!api || ids.length === 0) return;
      setAuthById((prev) => {
        const next = { ...prev };
        for (const id of ids) {
          if (!next[id]) next[id] = { status: "checking" };
        }
        return next;
      });
      try {
        const results = await api.checkAuth({ agents: ids, commandOverrides });
        setAuthById((prev) => {
          const next = { ...prev };
          for (const [id, info] of Object.entries(results)) {
            next[id] = info;
          }
          return next;
        });
      } catch {
        setAuthById((prev) => {
          const next = { ...prev };
          for (const id of ids) {
            next[id] = { status: "unknown" };
          }
          return next;
        });
      }
    },
    [commandOverrides],
  );

  const runLiveScan = useCallback(
    async (refresh = true) => {
      setScanning(true);
      try {
        await Promise.all([loadAvailability(refresh), loadCustomAgents()]);
        const latest = useAgentAvailabilityStore.getState().byId;
        const installedIds = BUILTIN_AGENTS.filter(
          (a) => latest[a.id]?.installed === true,
        ).map((a) => a.id);
        if (installedIds.length > 0) {
          await checkAuthForInstalled(installedIds);
        }
      } finally {
        setScanning(false);
      }
    },
    [loadAvailability, loadCustomAgents, checkAuthForInstalled],
  );

  // Initial scan on open.
  useEffect(() => {
    if (!open) return;
    void runLiveScan(true);
  }, [open, runLiveScan]);

  // Live 2-second polling loop while on Step 1 with zero agents installed.
  useEffect(() => {
    if (!open || step !== 0 || !zeroAgentsDetected) return;
    const timer = window.setInterval(() => {
      void loadAvailability(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [open, step, zeroAgentsDetected, loadAvailability]);

  // Whenever installedBuiltins expands (e.g. from polling), run auth check.
  useEffect(() => {
    if (!open || installedBuiltins.length === 0) return;
    const unchecked = installedBuiltins
      .map((a) => a.id)
      .filter((id) => !authById[id]);
    if (unchecked.length > 0) {
      void checkAuthForInstalled(unchecked);
    }
  }, [open, installedBuiltins, authById, checkAuthForInstalled]);

  // Auto-seat the best ready Manager as soon as agents are detected.
  useEffect(() => {
    if (terminalsOnly || availableManagers.length === 0) return;
    if (selectedManagerId && availableManagers.some((m) => m.id === selectedManagerId)) {
      return;
    }
    const readyFirst = availableManagers.find(
      (m) => m.kind === "builtin" && authById[m.id]?.status === "ready",
    );
    setSelectedManagerId((readyFirst ?? availableManagers[0]).id);
  }, [availableManagers, authById, selectedManagerId, terminalsOnly]);

  // Lazy-fetch the ACP Registry the first time the Connect view opens.
  useEffect(() => {
    if (view === "connect" && !registry && !registryLoading && !registryError) {
      void fetchRegistry(false);
    }
  }, [view, registry, registryLoading, registryError, fetchRegistry]);

  // The "connected" line and the card glow are a moment, not a state.
  useEffect(() => {
    if (!advancedNotice && !justAddedId) return;
    const timer = window.setTimeout(() => {
      setAdvancedNotice(null);
      setJustAddedId(null);
    }, 4200);
    return () => window.clearTimeout(timer);
  }, [advancedNotice, justAddedId]);

  const registryMatches = useMemo(() => {
    // Built-in agents (Claude, Codex, Antigravity, OpenCode) have first-class
    // support above; their ACP wrappers would only show up as duplicates.
    const list = (registry?.agents ?? []).filter((a) => !builtinOverlapForRegistryId(a.id));
    const q = registryQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q),
    );
  }, [registry, registryQuery]);

  const activeManager: SelectedManager | null = useMemo(() => {
    if (terminalsOnly || !selectedManagerId) return null;
    return availableManagers.find((m) => m.id === selectedManagerId) ?? null;
  }, [terminalsOnly, selectedManagerId, availableManagers]);

  const handleGuidedSignIn = useCallback(
    async (harness: "claude" | "codex" | "antigravity") => {
      const api = window.feynest?.onboarding;
      if (!api || signingInId) return;
      setSigningInId(harness);
      try {
        const res = await api.signIn({ harness, commandOverrides });
        if (res.ok) {
          setAuthById((prev) => ({
            ...prev,
            [harness]: { status: "ready", email: res.email },
          }));
          setTerminalsOnly(false);
          setSelectedManagerId(harness);
          notify("info", `Signed in to ${BUILTIN_AGENTS.find((a) => a.id === harness)?.name ?? harness}`);
        } else if (res.error) {
          notify("warn", res.error);
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : String(err));
      } finally {
        setSigningInId(null);
      }
    },
    [commandOverrides, notify, signingInId],
  );

  const handleCopyInstall = useCallback(
    async (id: string, cmd: string) => {
      try {
        await navigator.clipboard.writeText(cmd);
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      } catch {
        notify("info", cmd);
      }
    },
    [notify],
  );

  /** Seat a just-added agent and go back to the cards, where it lands selected. */
  const seatAddedAgent = useCallback((id: string, name: string, how: string) => {
    setTerminalsOnly(false);
    setSelectedManagerId(id);
    setAdvancedNotice(`${name} ${how}`);
    setJustAddedId(id);
    setView("agents");
  }, []);

  const handleInstallRegistryAgent = useCallback(
    async (entry: AcpRegistryAgent) => {
      setInstallingRegistryId(entry.id);
      setRegistryInstallError(null);
      setAdvancedNotice(null);
      try {
        const res = await installFromRegistry(entry.id);
        if (res.ok) {
          seatAddedAgent(res.agent.id, res.agent.name, "connected");
        } else {
          setRegistryInstallError(`${entry.name}: ${res.error}`);
        }
      } catch (err) {
        setRegistryInstallError(
          `${entry.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        setInstallingRegistryId(null);
      }
    },
    [installFromRegistry, seatAddedAgent],
  );

  const customCommandParts = useMemo(() => splitArgString(customCommand.trim()), [customCommand]);
  const customCanSave =
    !customSaving && customName.trim().length > 0 && customCommandParts.length > 0;

  const handleSaveCustomCli = useCallback(async () => {
    const name = customName.trim();
    // One field takes the whole launch line ("aider --model sonnet",
    // "goose acp"): the first word runs, the rest are its arguments.
    const [command, ...args] = customCommandParts;
    if (!name || !command) return;
    if (customAgents.some((a) => a.name.trim().toLowerCase() === name.toLowerCase())) {
      setCustomError(`You already have an agent named “${name}”. Pick another name.`);
      return;
    }
    setCustomSaving(true);
    setCustomError(null);
    setAdvancedNotice(null);
    try {
      const res = await saveCustomAgent({
        name,
        command,
        args,
        protocol: customProtocol,
        supportsTerminal: customProtocol === "pty-only",
        enabled: true,
      });
      if (res.ok) {
        setCustomName("");
        setCustomCommand("");
        seatAddedAgent(res.agent.id, res.agent.name, "added");
      } else {
        setCustomError(res.error);
      }
    } catch (err) {
      setCustomError(err instanceof Error ? err.message : String(err));
    } finally {
      setCustomSaving(false);
    }
  }, [customAgents, customCommandParts, customName, customProtocol, saveCustomAgent, seatAddedAgent]);

  const selectFolderPath = useCallback(async (dirPath: string, isStarter = false) => {
    const inspection = window.feynest?.onboarding
      ? await window.feynest.onboarding.inspectFolder(dirPath)
      : { kind: isStarter ? ("starter" as const) : ("general" as const), hasGit: false, hasPackageJson: false, fileCount: 0 };
    const cleanPath = dirPath.replace(/[\\/]+$/, "");
    const name = cleanPath.split(/[\\/]/).pop() || dirPath;
    setFolder({
      path: dirPath,
      name,
      kind: isStarter ? "starter" : inspection.kind,
      isStarter,
      hasGit: inspection.hasGit,
      hasPackageJson: inspection.hasPackageJson,
    });
  }, []);

  const pickRealFolder = useCallback(async () => {
    const api = window.feynest?.project;
    if (!api) return;
    setBusy(true);
    try {
      const picked = await api.selectDirectory();
      if (picked) {
        await selectFolderPath(picked, false);
      }
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [notify, selectFolderPath]);

  const pickStarterFolder = useCallback(async () => {
    const api = window.feynest?.onboarding;
    if (!api || folder?.isStarter) return;
    setBusy(true);
    try {
      const created = await api.createStarter();
      await selectFolderPath(created.path, true);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [folder?.isStarter, notify, selectFolderPath]);

  const onDrop = useCallback(
    async (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setOver(false);
      if (step !== 1) return;
      const paths = [...event.dataTransfer.items].flatMap((item) => {
        const file =
          item.kind === "file" && item.webkitGetAsEntry()?.isDirectory
            ? item.getAsFile()
            : null;
        const p = file && window.feynest.fs.getFilePath(file);
        return p ? [p] : [];
      });
      if (paths.length === 0) {
        notify("info", t.onboarding_drop_folders_only);
        return;
      }
      setBusy(true);
      try {
        await selectFolderPath(paths[0], false);
      } finally {
        setBusy(false);
      }
    },
    [notify, selectFolderPath, step, t.onboarding_drop_folders_only],
  );

  const dismissModalOnly = useCallback(() => {
    if (closedRef.current) return;
    closedRef.current = true;
    setDismissed(true);
    setFirstRunOpen(false);
    closeReplay();
    skipManager();
  }, [closeReplay, setDismissed]);

  /**
   * Which CLIs the pre-trust switch writes to. Claude Code, Codex, and Antigravity
   * keep a trusted-folder list: the seated Manager when it is one of them, otherwise
   * whichever of them are installed (so terminals started later skip the prompt).
   */
  const trustTargets = useMemo<Array<"claude" | "codex" | "antigravity">>(() => {
    if (
      activeManager?.kind === "builtin" &&
      (activeManager.id === "claude" || activeManager.id === "codex" || activeManager.id === "antigravity")
    ) {
      return [activeManager.id];
    }
    const out: Array<"claude" | "codex" | "antigravity"> = [];
    if (availability.claude?.installed) out.push("claude");
    if (availability.codex?.installed) out.push("codex");
    if (availability.antigravity?.installed) out.push("antigravity");
    return out;
  }, [
    activeManager,
    availability.claude?.installed,
    availability.codex?.installed,
    availability.antigravity?.installed,
  ]);

  const completeAndOpenWorkdesk = useCallback(async () => {
    if (closedRef.current) return;
    setBusy(true);
    try {
      // 1. Optional explicit pre-trust before launching Manager
      if (folder && preTrustConsent && trustTargets.length > 0 && window.feynest?.onboarding) {
        await window.feynest.onboarding.trustFolder({
          folder: folder.path,
          agents: trustTargets,
        });
      }

      // 2. Add the chosen folder to the scene (or reuse if already present)
      let targetProject = folder
        ? useProjectStore.getState().projects.find((p) => p.path === folder.path) ?? null
        : useProjectStore.getState().projects[0] ?? null;

      if (folder && !targetProject) {
        targetProject = await addProjectFromDirectoryPath(folder.path, t);
      }

      closedRef.current = true;
      setDismissed(true);
      setFirstRunOpen(false);
      closeReplay();
      skipManager();

      // Calm minute-1 chrome: keep Navigator tucked in rail until opened.
      useChatDockStore.getState().setListOpen(false);

      if (targetProject && folder) {
        useOnboardingStore.getState().setStarterContext({
          projectId: targetProject.id,
          folderPath: folder.path,
          folderName: folder.name,
          kind: folder.kind,
        });
      }

      // 3. Seat Manager after modal unmounts so nothing renders behind the scrim.
      const worktree = targetProject?.worktrees[0];
      const where =
        targetProject && worktree
          ? { projectId: targetProject.id, worktreeId: worktree.id }
          : undefined;

      window.setTimeout(() => {
        if (activeManager && where) {
          if (activeManager.kind === "builtin") {
            startManager(activeManager.id as BuiltinAgentId, where);
          } else {
            startManager("custom", { ...where, customAgentId: activeManager.id });
          }
        }
        // Launch 9-stop Spotlight Tour immediately on first landing (never after first prompt).
        const seen = usePreferencesStore.getState().seenHints[SPOTLIGHT_TOUR_HINT_ID];
        if (!seen || replayOpen) {
          useOnboardingStore.getState().startTour(0);
        }
      }, 160);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, [
    activeManager,
    closeReplay,
    folder,
    notify,
    preTrustConsent,
    replayOpen,
    setDismissed,
    t,
    trustTargets,
  ]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        // Esc steps out of the Connect view first; only then leaves setup.
        if (step === 0 && view === "connect") setView("agents");
        else dismissModalOnly();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, dismissModalOnly, step, view]);

  if (!open || closedRef.current) return null;

  const home = window.feynest?.app.homePath ?? "";
  const trustNames = trustTargets.map((id) => BUILTIN_AGENTS.find((a) => a.id === id)?.name ?? id);
  const trustLabel =
    trustNames.length <= 2
      ? trustNames.join(" and ")
      : `${trustNames.slice(0, -1).join(", ")}, and ${trustNames[trustNames.length - 1]}`;
  const customFolder = folder && !folder.isStarter ? folder : null;
  const starterPicked = folder?.isStarter === true;
  const mark = { "--mark": `url(${feynestMark})` } as CSSProperties;
  const agentCount = availableManagers.length;
  // Cards stay big and tactile: 1–2 side by side, 3 in a row, 4 as a 2×2,
  // 5–6 in two rows of three, more as a compact grid of four.
  const cols =
    agentCount <= 2 ? Math.max(1, agentCount) : agentCount === 3 ? 3 : agentCount === 4 ? 2 : agentCount <= 6 ? 3 : 4;
  const viewKey =
    step === 1 ? "folder" : view === "connect" ? "connect" : zeroAgentsDetected ? "install" : "agents";
  const canContinue = detectionResolved || agentCount > 0;

  const goToFolderStep = (withoutAgent: boolean) => {
    if (withoutAgent) setTerminalsOnly(true);
    setView("agents");
    setStep(1);
  };

  return (
    <div
      className="tc-onboarding fixed inset-0 z-[var(--z-modal)] grid place-items-center p-6"
      role="dialog"
      aria-modal="true"
      aria-label={step === 0 ? "Choose your Manager" : "Pick your first folder"}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (step === 1) setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => void onDrop(e)}
    >
      <div className="tc-onboarding-scrim" />
      <div className="tc-ob" data-view={viewKey}>
        <header className="tc-ob-top">
          <span className="tc-ob-top-mark tc-ob-brand-mark" style={mark} aria-hidden="true" />
          <ol className="tc-ob-steps" aria-label="Setup progress">
            {(["Agent", "Folder"] as const).map((label, idx) => (
              <li key={label} data-state={idx === step ? "current" : idx < step ? "done" : "todo"}>
                <button
                  type="button"
                  disabled={idx !== 0 || step === 0 || busy}
                  onClick={() => setStep(0)}
                  aria-current={idx === step ? "step" : undefined}
                >
                  <span className="tc-ob-step-num">
                    {idx < step ? <Check size={10} strokeWidth={3} /> : idx + 1}
                  </span>
                  <span>{label}</span>
                </button>
              </li>
            ))}
          </ol>
          <Button tone="quiet" size="sm" className="tc-ob-skip" onClick={dismissModalOnly} disabled={busy}>
            {t.onboarding_skip}
          </Button>
        </header>

        <div className="tc-ob-body">
          <div className="tc-ob-view" key={viewKey}>
            {/* ── Surface A · 1+ agents: big tactile cards, nothing to scroll ── */}
            {viewKey === "agents" && (
              <>
                <div className="tc-ob-hero">
                  <h1 className="tc-ob-title">Who leads your workdesk?</h1>
                  <p className="tc-ob-sub" aria-live="polite">
                    {advancedNotice ? (
                      <span className="tc-ob-added">
                        <Check size={13} strokeWidth={2.6} />
                        {advancedNotice}
                      </span>
                    ) : canContinue ? (
                      <>
                        <span>Found on this Mac</span>
                        <span className="tc-ob-sep" aria-hidden="true">·</span>
                        <button
                          type="button"
                          className="tc-ob-link"
                          disabled={scanning}
                          onClick={() => void runLiveScan(true)}
                          title="Look again for agents and sign-ins"
                        >
                          <RefreshCw size={11} className={scanning ? "animate-spin" : undefined} />
                          {scanning ? "Scanning" : "Re-scan"}
                        </button>
                      </>
                    ) : (
                      <span>Looking for agents on this Mac…</span>
                    )}
                  </p>
                </div>

                {agentCount === 0 ? (
                  <div className="tc-ob-agents" style={{ "--cols": 2 } as CSSProperties} aria-hidden="true">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="tc-ob-agent is-ghost" />
                    ))}
                  </div>
                ) : (
                  <div
                    className="tc-ob-agents"
                    role="radiogroup"
                    aria-label="Detected agents"
                    style={{ "--cols": cols } as CSSProperties}
                    data-compact={cols === 4 || undefined}
                  >
                    {availableManagers.map((agent) => {
                      const isBuiltin = agent.kind === "builtin";
                      const meta = isBuiltin ? BUILTIN_AGENTS.find((b) => b.id === agent.id) : undefined;
                      const det = isBuiltin ? availability[agent.id] : undefined;
                      const auth = isBuiltin ? authById[agent.id] : undefined;
                      const selected = !terminalsOnly && selectedManagerId === agent.id;
                      const needsSignIn = isBuiltin && auth?.status === "needs_signin";
                      const checking = isBuiltin && (!auth || auth.status === "checking");
                      const isReady = !isBuiltin || auth?.status === "ready";
                      const tone = checking ? "checking" : needsSignIn ? "warn" : isReady ? "ok" : "idle";
                      const statusText = !isBuiltin
                        ? agent.protocolLabel === "ACP"
                          ? "ACP agent"
                          : "Terminal CLI"
                        : checking
                          ? "Checking…"
                          : needsSignIn
                            ? "Sign in needed"
                            : isReady
                              ? auth?.email ?? "Ready"
                              : "Detected";
                      const copyKey = `signin:${agent.id}`;
                      return (
                        <div
                          key={agent.id}
                          className="tc-ob-agent"
                          data-agent-id={agent.id}
                          data-selected={selected || undefined}
                          data-fresh={justAddedId === agent.id || undefined}
                        >
                          <button
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            aria-label={`${agent.label}, ${statusText}`}
                            className="tc-ob-agent-hit"
                            onClick={() => {
                              setTerminalsOnly(false);
                              setSelectedManagerId(agent.id);
                            }}
                          />
                          <span className="tc-ob-agent-well">
                            <AgentGlyph manager={agent} size={30} />
                          </span>
                          <span className="tc-ob-agent-tick" aria-hidden="true">
                            <Check size={11} strokeWidth={3} />
                          </span>
                          <span className="tc-ob-agent-name">
                            <span className="tc-ob-agent-label">{agent.label}</span>
                            {det?.version && <span className="tc-ob-agent-ver">{det.version}</span>}
                          </span>
                          <span className="tc-ob-agent-foot">
                            <span className="tc-ob-agent-status" data-tone={tone} title={statusText}>
                              <span className="tc-ob-dot" aria-hidden="true" />
                              <span className="tc-ob-agent-status-text">{statusText}</span>
                            </span>
                            {needsSignIn && meta?.supportsGuidedLogin && (
                              <Button
                                tone="neutral"
                                size="sm"
                                className="tc-ob-agent-action"
                                disabled={signingInId !== null}
                                busy={signingInId === meta.id}
                                leading={<KeyRound size={12} />}
                                onClick={() =>
                                  void handleGuidedSignIn(meta.id as "claude" | "codex" | "antigravity")
                                }
                              >
                                {signingInId === meta.id ? "Signing in…" : "Sign in"}
                              </Button>
                            )}
                            {needsSignIn && !meta?.supportsGuidedLogin && meta?.signInCmd && (
                              <button
                                type="button"
                                className="tc-ob-cmd tc-ob-agent-action"
                                title="Copy, run it in a terminal, then Re-scan"
                                onClick={() => void handleCopyInstall(copyKey, meta.signInCmd!)}
                              >
                                <code>{meta.signInCmd}</code>
                                <span className="tc-ob-cmd-copy" data-done={copiedId === copyKey || undefined}>
                                  {copiedId === copyKey ? <Check size={12} strokeWidth={2.6} /> : <Copy size={12} />}
                                </span>
                              </button>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="tc-ob-quiet-row">
                  <button
                    type="button"
                    className="tc-ob-pill"
                    aria-pressed={terminalsOnly}
                    disabled={agentCount === 0}
                    onClick={() => setTerminalsOnly((v) => !v)}
                  >
                    <span className="tc-ob-pill-box" aria-hidden="true">
                      {terminalsOnly && <Check size={10} strokeWidth={3.2} />}
                    </span>
                    Terminals only, no Manager
                  </button>
                  <button type="button" className="tc-ob-pill" onClick={() => setView("connect")}>
                    <Plus size={13} />
                    Connect another agent
                  </button>
                </div>
              </>
            )}

            {/* ── Surface B · 0 agents: four installers, listening live ── */}
            {viewKey === "install" && (
              <>
                <div className="tc-ob-hero">
                  <h1 className="tc-ob-title">Bring your first agent</h1>
                  <p className="tc-ob-sub" role="status">
                    <span className="tc-ob-listen">
                      <span className="tc-ob-listen-dot" aria-hidden="true" />
                      Listening for installs
                    </span>
                    <span className="tc-ob-sep" aria-hidden="true">·</span>
                    <span>Run one in Terminal and it appears here</span>
                  </p>
                </div>
                <div className="tc-ob-agents" style={{ "--cols": 2 } as CSSProperties}>
                  {BUILTIN_AGENTS.map((agent) => (
                    <div key={agent.id} className="tc-ob-agent is-install">
                      <span className="tc-ob-agent-well">
                        <img src={agent.icon} alt="" className={agent.opaque ? "tile" : undefined} />
                      </span>
                      <button
                        type="button"
                        className="tc-ob-corner-link"
                        title={`${agent.name} install guide`}
                        aria-label={`Open ${agent.name} install guide`}
                        onClick={() => window.open(agent.installUrl, "_blank", "noopener")}
                      >
                        <ExternalLink size={13} />
                      </button>
                      <span className="tc-ob-agent-name">
                        <span className="tc-ob-agent-label">{agent.name}</span>
                        <span className="tc-ob-agent-vendor">{agent.vendor}</span>
                      </span>
                      <button
                        type="button"
                        className="tc-ob-cmd is-wide"
                        title={`Copy: ${agent.installCmd}`}
                        aria-label={`Copy ${agent.name} install command`}
                        onClick={() => void handleCopyInstall(agent.id, agent.installCmd)}
                      >
                        <span className="tc-ob-cmd-prompt" aria-hidden="true">$</span>
                        <code>{agent.installCmd}</code>
                        <span className="tc-ob-cmd-copy" data-done={copiedId === agent.id || undefined}>
                          {copiedId === agent.id ? (
                            <>
                              <Check size={12} strokeWidth={2.6} />
                              Copied
                            </>
                          ) : (
                            <Copy size={12} />
                          )}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
                <div className="tc-ob-quiet-row">
                  <button type="button" className="tc-ob-pill" onClick={() => setView("connect")}>
                    <Plus size={13} />
                    Connect another agent
                  </button>
                </div>
              </>
            )}

            {/* ── Connect: ACP Registry and your own command, side by side ── */}
            {viewKey === "connect" && (
              <>
                <div className="tc-ob-hero">
                  <h1 className="tc-ob-title">Connect an agent</h1>
                  <p className="tc-ob-sub">From the ACP Registry, or any command you already run.</p>
                </div>
                <div className="tc-ob-connect">
                  <section className="tc-ob-panel" aria-label="ACP Registry">
                    <div className="tc-ob-panel-head">
                      <span className="tc-ob-panel-title">ACP Registry</span>
                      {registry && <span className="tc-ob-count">{registryMatches.length}</span>}
                    </div>
                    <SearchInput
                      value={registryQuery}
                      onChange={setRegistryQuery}
                      placeholder="Search Goose, Gemini, Cursor…"
                      aria-label="Search the ACP Registry"
                    />
                    {registryError && (
                      <div className="tc-ob-adv-error" role="alert">
                        <span>Couldn’t load the registry.</span>
                        <Button tone="quiet" size="sm" onClick={() => void fetchRegistry(true)}>
                          Retry
                        </Button>
                      </div>
                    )}
                    {registryInstallError && (
                      <div className="tc-ob-adv-error" role="alert">
                        <span>{registryInstallError}</span>
                      </div>
                    )}
                    <div className="tc-ob-reg-list" aria-busy={registryLoading || undefined}>
                      {registryLoading && !registry &&
                        [0, 1, 2, 3, 4].map((i) => <div key={i} className="tc-ob-reg-row is-ghost" />)}
                      {registry && registryMatches.length === 0 && (
                        <div className="tc-ob-adv-note">No agents match “{registryQuery.trim()}”.</div>
                      )}
                      {registryMatches.map((item) => {
                        const installedAgent = customAgents.find((a) => a.registryId === item.id);
                        const runner = selectAcpDistribution(item, platformTarget, runners);
                        const missingRunner =
                          (runner?.kind === "npx" && !runners.npx) || (runner?.kind === "uvx" && !runners.uvx);
                        const isSeated =
                          !!installedAgent && !terminalsOnly && selectedManagerId === installedAgent.id;
                        const installing = installingRegistryId === item.id;
                        return (
                          <div key={item.id} className="tc-ob-reg-row">
                            <span className="tc-ob-reg-well">
                              <MonoIcon url={item.icon} name={item.name} size={18} />
                            </span>
                            <div className="tc-ob-reg-copy">
                              <span className="tc-ob-reg-name">{item.name}</span>
                              <span className="tc-ob-reg-desc" title={item.description || item.id}>
                                {item.description || item.id}
                              </span>
                            </div>
                            {installedAgent ? (
                              <Button
                                tone="quiet"
                                size="sm"
                                disabled={isSeated}
                                leading={isSeated ? <Check size={12} /> : undefined}
                                onClick={() => seatAddedAgent(installedAgent.id, installedAgent.name, "selected")}
                              >
                                {isSeated ? "Selected" : "Use"}
                              </Button>
                            ) : !runner || missingRunner ? (
                              <span
                                className="tc-ob-reg-unavail"
                                title={
                                  !runner
                                    ? `No build for this Mac (${platformTarget ?? "unknown"})`
                                    : `Install ${runner.kind} on your PATH first`
                                }
                              >
                                {!runner ? "Not for this Mac" : `Needs ${runner.kind}`}
                              </span>
                            ) : (
                              <Button
                                tone="neutral"
                                size="sm"
                                busy={installing}
                                disabled={installingRegistryId !== null}
                                onClick={() => void handleInstallRegistryAgent(item)}
                              >
                                {installing ? "Connecting…" : "Connect"}
                              </Button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  <form
                    className="tc-ob-panel tc-ob-custom"
                    aria-label="Your own command"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (customCanSave) void handleSaveCustomCli();
                    }}
                  >
                    <div className="tc-ob-panel-head">
                      <span className="tc-ob-panel-title">Your own command</span>
                    </div>
                    <Segmented
                      as="radio"
                      fill
                      label="How Feynest talks to this agent"
                      value={customProtocol}
                      onChange={(next) => {
                        setCustomProtocol(next);
                        setCustomError(null);
                      }}
                      options={[
                        { value: "pty-only", label: "Terminal CLI" },
                        { value: "acp", label: "ACP chat" },
                      ]}
                    />
                    <Field label="Name" htmlFor="tc-ob-custom-name">
                      <TextInput
                        id="tc-ob-custom-name"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={customProtocol === "acp" ? "Goose" : "Aider"}
                        value={customName}
                        onChange={(e) => {
                          setCustomName(e.target.value);
                          setCustomError(null);
                        }}
                      />
                    </Field>
                    <Field label="Command" htmlFor="tc-ob-custom-cmd">
                      <TextInput
                        id="tc-ob-custom-cmd"
                        className="tc-ob-mono-input"
                        autoComplete="off"
                        spellCheck={false}
                        placeholder={customProtocol === "acp" ? "goose acp" : "aider --model sonnet"}
                        value={customCommand}
                        invalid={Boolean(customError)}
                        onChange={(e) => {
                          setCustomCommand(e.target.value);
                          setCustomError(null);
                        }}
                      />
                    </Field>
                    <p
                      className={customError ? "tc-ob-adv-error-text" : "tc-ob-adv-hint"}
                      role={customError ? "alert" : undefined}
                    >
                      {customError ??
                        (customProtocol === "acp" ? "Speaks ACP, chats in Manager Chat." : "Opens in a terminal tile.")}
                    </p>
                    <Button
                      type="submit"
                      tone="primary"
                      size="md"
                      className="tc-ob-custom-submit"
                      busy={customSaving}
                      disabled={!customCanSave}
                      leading={<Plus size={14} />}
                    >
                      {customSaving ? "Adding…" : "Add agent"}
                    </Button>
                  </form>
                </div>
              </>
            )}

            {/* ── Surface C · the first folder: two living tiles ── */}
            {viewKey === "folder" && (
              <>
                <div className="tc-ob-hero">
                  <h1 className="tc-ob-title">Pick your first folder</h1>
                  <p className="tc-ob-sub" aria-live="polite">
                    {over ? t.onboarding_drop_now : "Start with one. Add more anytime."}
                  </p>
                </div>
                <div
                  className="tc-ob-tiles"
                  role="radiogroup"
                  aria-label="First folder"
                  data-over={over || undefined}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={Boolean(customFolder)}
                    className="tc-ob-tile"
                    data-selected={customFolder ? "" : undefined}
                    disabled={busy}
                    onClick={() => void pickRealFolder()}
                    title={customFolder ? `${customFolder.path}\nClick to choose a different folder` : undefined}
                  >
                    <span className="tc-ob-tile-tick" aria-hidden="true">
                      <Check size={12} strokeWidth={3} />
                    </span>
                    <span className="tc-ob-tile-art is-folder" aria-hidden="true">
                      <span className="tc-ob-drop-ring" />
                      <span className="tc-ob-tile-icon">
                        <PebbleIcon name="files" size={84} />
                      </span>
                      {customFolder && (
                        <span className="tc-ob-tile-chips" key={customFolder.path}>
                          <span className="tc-ob-tile-chip">{folderKindBadge(customFolder.kind)}</span>
                          {customFolder.hasGit && <span className="tc-ob-tile-chip">Git</span>}
                          {customFolder.hasPackageJson && <span className="tc-ob-tile-chip">package.json</span>}
                        </span>
                      )}
                    </span>
                    <span className="tc-ob-tile-text">
                      {customFolder ? (
                        <>
                          <span className="tc-ob-tile-title" title={customFolder.name}>{customFolder.name}</span>
                          <span className="tc-ob-tile-desc is-path" title={customFolder.path}>
                            {displayFolderPath(customFolder.path, home)}
                            <span className="tc-ob-tile-change">Change</span>
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="tc-ob-tile-title">Choose a folder</span>
                          <span className="tc-ob-tile-desc">or drop one anywhere here</span>
                        </>
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={starterPicked}
                    className="tc-ob-tile"
                    data-selected={starterPicked ? "" : undefined}
                    disabled={busy}
                    onClick={() => void pickStarterFolder()}
                  >
                    <span className="tc-ob-tile-tick" aria-hidden="true">
                      <Check size={12} strokeWidth={3} />
                    </span>
                    <span className="tc-ob-tile-art is-starter" aria-hidden="true">
                      {/* A workdesk in miniature: the manager, an idea on a
                          sticky and the plan it made, wired together. */}
                      <span className="tc-ob-mini">
                        <svg className="tc-ob-mini-wires" viewBox="0 0 300 140" width="300" height="140">
                          <path d="M120 58 C152 58 152 30 184 30" />
                          <path d="M120 82 C150 82 146 109 174 109" />
                          <circle cx="184" cy="30" r="2.6" />
                          <circle cx="174" cy="109" r="2.6" />
                        </svg>
                        <span className="tc-ob-mini-card is-manager">
                          <span className="tc-ob-mini-head">
                            <span className="tc-ob-mini-avatar">
                              <span className="tc-ob-brand-mark" style={mark} />
                            </span>
                            <span className="tc-ob-mini-name">Manager</span>
                            <span className="tc-ob-mini-live" />
                          </span>
                          <span className="tc-ob-mini-bubble is-me" />
                          <span className="tc-ob-mini-bubble" />
                        </span>
                        <span className="tc-ob-mini-card is-sticky">
                          <span className="tc-ob-mini-name">Ideas</span>
                          <i />
                          <i />
                          <i />
                        </span>
                        <span className="tc-ob-mini-card is-artifact">
                          <span className="tc-ob-mini-name">Plan</span>
                          <span className="tc-ob-mini-chart">
                            <b />
                            <b />
                            <b />
                            <b />
                            <b />
                          </span>
                        </span>
                      </span>
                    </span>
                    <span className="tc-ob-tile-text">
                      <span className="tc-ob-tile-title">Feynest Starter</span>
                      <span className="tc-ob-tile-desc">A ready-made workdesk to explore</span>
                    </span>
                  </button>
                </div>

                {trustTargets.length > 0 && (
                  <div
                    className="tc-ob-trust"
                    data-dim={folder ? undefined : ""}
                    title={`Adds the folder to ${trustLabel}’s trusted folders, so agents start without a trust prompt.`}
                  >
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>Pre-trust in {trustLabel}</span>
                    <Switch
                      checked={preTrustConsent}
                      label={`Pre-trust folder in ${trustLabel}`}
                      onChange={(checked) => setPreTrustConsent(checked)}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <footer className="tc-ob-foot">
          <SetupSummary
            manager={activeManager}
            terminalsOnly={terminalsOnly || zeroAgentsDetected}
            folder={step === 1 ? folder : undefined}
            showFolder={step === 1}
            hidden={viewKey === "install" || (!activeManager && !terminalsOnly)}
          />
          <div className="tc-ob-foot-actions">
            {(step > 0 || viewKey === "connect") && (
              <Button
                tone="neutral"
                size="md"
                disabled={busy}
                onClick={() => (step > 0 ? setStep(0) : setView("agents"))}
              >
                {t.onboarding_back}
              </Button>
            )}
            {step === 0 ? (
              zeroAgentsDetected ? (
                <Button tone="neutral" size="md" disabled={busy} onClick={() => goToFolderStep(true)}>
                  Skip to terminals
                </Button>
              ) : (
                <Button
                  tone="primary"
                  size="md"
                  className="tc-ob-cta"
                  disabled={busy || !canContinue}
                  trailing={<ArrowRight size={14} />}
                  onClick={() => goToFolderStep(false)}
                >
                  Continue
                </Button>
              )
            ) : (
              <Button
                tone="primary"
                size="md"
                className="tc-ob-cta"
                busy={busy}
                disabled={!folder}
                title={folder ? undefined : "Pick a folder or Feynest Starter first"}
                trailing={busy ? undefined : <ArrowRight size={14} />}
                onClick={() => void completeAndOpenWorkdesk()}
              >
                {busy ? "Opening…" : t.onboarding_open}
              </Button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

/**
 * A registry/custom agent icon. ACP Registry icons are monochrome SVGs drawn in
 * `currentColor`, which an <img> renders black (invisible on dark surfaces), so
 * paint them as a mask filled with the text colour; fall back to the initial.
 */
function MonoIcon({ url, name, size }: { url?: string; name: string; size: number }) {
  if (!url) {
    return (
      <span className="tc-ob-mono-fallback" style={{ width: size, height: size }} aria-hidden="true">
        {(name.trim()[0] ?? "A").toUpperCase()}
      </span>
    );
  }
  return (
    <span
      className="tc-ob-mono-icon"
      aria-hidden="true"
      style={{ width: size, height: size, "--icon": `url("${url}")` } as CSSProperties}
    />
  );
}

function AgentGlyph({ manager, size }: { manager: SelectedManager; size: number }) {
  if (manager.icon && !manager.monoIcon) {
    return (
      <img
        src={manager.icon}
        alt=""
        className={manager.opaque ? "tile" : undefined}
        style={{ width: size, height: size }}
      />
    );
  }
  if (manager.icon) return <MonoIcon url={manager.icon} name={manager.label} size={size} />;
  return <Terminal size={Math.round(size * 0.64)} />;
}

/** Footer: what you're about to step into, as one quiet line. */
function SetupSummary({
  manager,
  terminalsOnly,
  folder,
  showFolder,
  hidden,
}: {
  manager: SelectedManager | null;
  terminalsOnly: boolean;
  folder: PickedFolder | null | undefined;
  showFolder: boolean;
  hidden: boolean;
}) {
  if (hidden) return <span className="tc-ob-summary" />;
  return (
    <span className="tc-ob-summary" aria-live="polite">
      <span className="tc-ob-summary-item">
        {manager && !terminalsOnly ? <AgentGlyph manager={manager} size={16} /> : <Terminal size={14} />}
        <span className="tc-ob-summary-text">
          {manager && !terminalsOnly ? manager.label : "Terminals only"}
        </span>
      </span>
      {showFolder && (
        <>
          <ArrowRight size={12} className="tc-ob-summary-arrow" aria-hidden="true" />
          <span className="tc-ob-summary-item" data-empty={folder ? undefined : ""}>
            <PebbleIcon name="files" size={16} />
            <span className="tc-ob-summary-text">{folder ? folder.name : "Choose a folder"}</span>
          </span>
        </>
      )}
    </span>
  );
}
