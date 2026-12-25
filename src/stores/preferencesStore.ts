import { create } from "zustand";
import type { TerminalType } from "../types/index.ts";
import type { AgentApprovalChoice } from "../terminal/agentApprovals";
import { DEFAULT_ATTENTION_PREFS, sanitizeAttentionPrefs, type AttentionPrefs } from "../../shared/attention";
import { DEFAULT_NOTCH_PREFS, sanitizeNotchPrefs, type NotchPrefs } from "../../shared/notch-island";
import type { AgentProviderConfig } from "../agentProviders";
import { AUTO_COMPACT_DEFAULT, autoCompactSetting } from "../../shared/auto-compact";
import { defaultProviderConfig, getPreset, PROVIDER_PRESETS } from "../agentProviders";
import {
  DEFAULT_WORKTREE_COMPACT_COLUMNS,
  sanitizeWorktreeCompactColumns,
} from "../canvas/worktreeCompactLayout";
import { DEFAULT_WALLPAPER_LOOK, sanitizeWallpaperLook, type WallpaperLook } from "../canvas/wallpaper";
import { sanitizeNewAgentMode, type NewAgentMode } from "../../shared/agent-capabilities";

const DEFAULT_FONT_SIZE = 13;
const DEFAULT_MIN_CONTRAST = 1;

export type TerminalRendererMode = "dom" | "webgl";

export type TerminalEngine = "xterm" | "wterm";

export interface CliCommandConfig {
  command: string;
  args: string[];
}

export type { NewAgentMode };

export interface StoredTerminalSize {
  w: number;
  h: number;
}

export const CHAT_FONT_SCALE_DEFAULT = 100;
export const CHAT_FONT_SCALE_MIN = 80;
export const CHAT_FONT_SCALE_MAX = 160;
export const CHAT_FONT_SCALE_STEP = 10;

export function clampChatFontScale(value: number): number {
  if (!Number.isFinite(value)) return CHAT_FONT_SCALE_DEFAULT;
  const snapped = Math.round(value / CHAT_FONT_SCALE_STEP) * CHAT_FONT_SCALE_STEP;
  return Math.max(CHAT_FONT_SCALE_MIN, Math.min(CHAT_FONT_SCALE_MAX, snapped));
}

/** Per-agent persisted preferences (T-97), replacing per-agent top-level toggles. */
export interface AgentPreference {
  fullAccess?: boolean | null;
}

interface PreferencesStore {
  /** tc-attachment:// URL of a user-picked local image shown behind the canvas, or null for none. */
  canvasBackgroundImage: string | null;
  /** How that image is shown: dim, blur, bottom fade, grid dots (src/canvas/wallpaper.ts). */
  wallpaperLook: WallpaperLook;
  managerBackgroundImage: string | null;
  managerWallpaperLook: WallpaperLook;
  /** Percentage scale for all agent chat views (80–160, default 100). */
  chatFontScale: number;
  terminalFontSize: number;
  terminalFontFamily: string;
  terminalRenderer: TerminalRendererMode;
  terminalEngine: TerminalEngine;
  composerEnabled: boolean;
  drawingEnabled: boolean;
  browserEnabled: boolean;
  /** Set once the user waves the getting-started guide away. */
  onboardingDismissed: boolean;
  summaryEnabled: boolean;
  globalSearchEnabled: boolean;
  petEnabled: boolean;
  completionGlowEnabled: boolean;
  activityHeatmapEnabled: boolean;
  trackpadSwipeFocusEnabled: boolean;
  worktreeCompactColumns: number;
  quitOnLastWindowClosed: boolean;
  summaryCli: "claude" | "codex";
  minimumContrastRatio: number;
  cliCommands: Partial<Record<TerminalType, CliCommandConfig>>;
  /**
   * User's preferred default size for newly-created terminals. Populated
   * the first time the user resizes a terminal; null/undefined means
   * "fall back to the panel-aware computed default". Decoupling the
   * default from the current sidebar state is the whole point — otherwise
   * opening the right panel between two `+ Terminal` clicks makes them
   * different sizes.
   */
  defaultTerminalSize: StoredTerminalSize | null;

  agentConfig: AgentProviderConfig;
  apiKeyReady: boolean;
  apiKeyConfigured: boolean;
  apiKeyMaskedHint: string | null;

  /**
   * Per-id flag bag for capability discovery cues. A cue is "seen" once
   * the user has acted on it or dismissed it. We persist only the `true`
   * side; absence means "not seen yet". Keeping the schema this thin
   * lets new cue ids drop in without a migration.
   */
  seenHints: Record<string, true>;
  /**
   * Project folders whose "set up agent instructions?" prompt was answered
   * Don't ask here. Kept per folder, so one answer never hides the prompt
   * for every project the way a seen hint does.
   */
  instructionsDeclined: string[];
  /**
   * Per project folder: whether agents started for you (Axiom, the
   * manager) may run without approvals, chosen once when one first asks
   * (T15.1). Absent means not asked yet.
   */
  agentApprovals: Record<string, AgentApprovalChoice>;
  /** Last explicit Codex permission choice; null keeps the new-user default. Synced with `agentPrefs.codex`. */
  codexFullAccess: boolean | null;
  /** Last explicit Antigravity permission choice; null keeps the new-user default (T-95). Synced with `agentPrefs.antigravity`. */
  antigravityFullAccess: boolean | null;
  /** Generic per-agent preferences keyed by adapter id (T-97). */
  agentPrefs: Record<string, AgentPreference>;
  /** Which system notifications to show (T16). */
  attentionPrefs: AttentionPrefs;
  /** macOS Notch Island companion preferences (T-103). */
  notchPrefs: NotchPrefs;
  /** The editor "Open in" offers first (T20); null means the first one found. */
  defaultEditor: string | null;
  /** The agent last chosen as a workdesk manager, offered first next time. */
  lastManagerAgent: string | null;
  setDefaultEditor: (editorId: string) => void;
  setLastManagerAgent: (agent: string) => void;
  /** How an agent you start opens: in its terminal, or as a chat (Claude, Codex, OpenCode). */
  newAgentMode: NewAgentMode;
  setNewAgentMode: (mode: NewAgentMode) => void;
  setCodexFullAccess: (value: boolean) => void;
  setAntigravityFullAccess: (value: boolean) => void;
  setAgentFullAccess: (agentId: string, value: boolean) => void;
  /** Claude and Codex tiles compact themselves at this many tokens; null leaves the agent's own default (shared/auto-compact.ts). */
  agentAutoCompactAt: number | null;
  setAgentAutoCompactAt: (value: number | null) => void;
  /**
   * Minutes an agent may sit idle before its process is stopped, to free
   * memory; it resumes its session when it's needed. Restored agents wait
   * asleep too. Null: agents always run (electron/agent-sleep.ts).
   */
  agentSleep: number | null;
  setAgentSleep: (minutes: number | null) => void;
  setManagerBackgroundImage: (url: string | null) => void;
  setManagerWallpaperLook: (change: Partial<WallpaperLook>) => void;
  setChatFontScale: (scale: number) => void;
  stepChatFontScale: (direction: "in" | "out") => void;
  resetChatFontScale: () => void;
  setWallpaperLook: (change: Partial<WallpaperLook>) => void;
  setAttentionPrefs: (change: Partial<AttentionPrefs>) => void;
  setNotchPrefs: (change: Partial<NotchPrefs>) => void;
  setCanvasBackgroundImage: (url: string | null) => void;
  setMinimumContrastRatio: (value: number) => void;
  setTerminalFontSize: (value: number) => void;
  setTerminalFontFamily: (fontId: string) => void;
  setTerminalRenderer: (mode: TerminalRendererMode) => void;
  setTerminalEngine: (engine: TerminalEngine) => void;
  setComposerEnabled: (value: boolean) => void;
  setDrawingEnabled: (value: boolean) => void;
  setBrowserEnabled: (value: boolean) => void;
  setOnboardingDismissed: (value: boolean) => void;
  setSummaryEnabled: (value: boolean) => void;
  setGlobalSearchEnabled: (value: boolean) => void;
  setPetEnabled: (value: boolean) => void;
  setCompletionGlowEnabled: (value: boolean) => void;
  setActivityHeatmapEnabled: (value: boolean) => void;
  setTrackpadSwipeFocusEnabled: (value: boolean) => void;
  setWorktreeCompactColumns: (value: number) => void;
  setQuitOnLastWindowClosed: (value: boolean) => void;
  setSummaryCli: (value: "claude" | "codex") => void;
  setCli: (type: TerminalType, config: CliCommandConfig | null) => void;
  setAgentConfig: (config: AgentProviderConfig) => void;
  patchAgentConfig: (patch: Partial<AgentProviderConfig>) => void;
  saveAgentApiKey: (apiKey: string) => Promise<void>;
  clearAgentApiKey: () => Promise<void>;
  setDefaultTerminalSize: (size: StoredTerminalSize | null) => void;
  markHintSeen: (hintId: string) => void;
  declineInstructions: (projectPath: string) => void;
  setAgentApproval: (projectPath: string, choice: AgentApprovalChoice) => void;
}

const STORAGE_KEY = "feynest-preferences";
const SECURE_API_KEY_STORAGE_KEY = "feynest-secure-apikey";
const PLAINTEXT_FALLBACK_PREFIX = "plain:";

interface SavedPrefs {
  canvasBackgroundImage: string | null;
  wallpaperLook: WallpaperLook;
  managerBackgroundImage: string | null;
  managerWallpaperLook: WallpaperLook;
  /** Percentage scale for all agent chat views (80–160, default 100). */
  chatFontScale: number;
  terminalFontSize: number;
  terminalFontFamily: string;
  terminalRenderer: TerminalRendererMode;
  terminalEngine: TerminalEngine;
  composerEnabled: boolean;
  drawingEnabled: boolean;
  browserEnabled: boolean;
  onboardingDismissed: boolean;
  summaryEnabled: boolean;
  globalSearchEnabled: boolean;
  petEnabled: boolean;
  completionGlowEnabled: boolean;
  activityHeatmapEnabled: boolean;
  trackpadSwipeFocusEnabled: boolean;
  worktreeCompactColumns: number;
  quitOnLastWindowClosed: boolean;
  summaryCli: "claude" | "codex";
  minimumContrastRatio: number;
  cliCommands: Partial<Record<TerminalType, CliCommandConfig>>;
  defaultTerminalSize: StoredTerminalSize | null;
  agentConfig: AgentProviderConfig;
  seenHints: Record<string, true>;
  instructionsDeclined: string[];
  agentApprovals: Record<string, AgentApprovalChoice>;
  /** Last explicit Codex permission choice; null keeps the new-user default. */
  codexFullAccess: boolean | null;
  /** Last explicit Antigravity permission choice; null keeps the new-user default (T-95). */
  antigravityFullAccess: boolean | null;
  /** Generic per-agent preferences keyed by adapter id (T-97). */
  agentPrefs: Record<string, AgentPreference>;
  /** Which system notifications to show (T16). */
  attentionPrefs: AttentionPrefs;
  /** macOS Notch Island companion preferences (T-103). */
  notchPrefs: NotchPrefs;
  defaultEditor: string | null;
  /** The agent last chosen as a workdesk manager, offered first next time. */
  lastManagerAgent: string | null;
  newAgentMode: NewAgentMode;
  agentAutoCompactAt: number | null;
  agentSleep: number | null;
}

/** The idle times an agent may be let sleep after, in minutes (Settings → Agent). */
export const AGENT_SLEEP_CHOICES = [10, 20, 60] as const;
export const AGENT_SLEEP_DEFAULT = 20;

/** A valid sleep setting (null is off), or undefined for anything else. */
export function agentSleepSetting(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === "number" && (AGENT_SLEEP_CHOICES as readonly number[]).includes(value) ? value : undefined;
}

function sanitizeAgentApprovals(value: unknown): Record<string, AgentApprovalChoice> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, AgentApprovalChoice> = {};
  for (const [path, choice] of Object.entries(value as Record<string, unknown>)) {
    if (path && (choice === "bypass" || choice === "ask")) out[path] = choice;
  }
  return out;
}

/**
 * Loads `agentPrefs` and migrates legacy `codexFullAccess` / `antigravityFullAccess`
 * fields without losing existing user choices.
 */
export function sanitizeAgentPrefs(
  rawPrefs: unknown,
  legacy: { codexFullAccess?: unknown; antigravityFullAccess?: unknown } = {},
): Record<string, AgentPreference> {
  const out: Record<string, AgentPreference> = {};
  if (rawPrefs && typeof rawPrefs === "object" && !Array.isArray(rawPrefs)) {
    for (const [agentId, entry] of Object.entries(rawPrefs as Record<string, unknown>)) {
      if (!agentId || !entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const fullAccess = (entry as Record<string, unknown>).fullAccess;
      if (typeof fullAccess === "boolean") {
        out[agentId] = { fullAccess };
      }
    }
  }
  if (out.codex?.fullAccess === undefined && typeof legacy.codexFullAccess === "boolean") {
    out.codex = { ...out.codex, fullAccess: legacy.codexFullAccess };
  }
  if (out.antigravity?.fullAccess === undefined && typeof legacy.antigravityFullAccess === "boolean") {
    out.antigravity = { ...out.antigravity, fullAccess: legacy.antigravityFullAccess };
  }
  return out;
}

/**
 * Resolves an agent's persisted Full-access preference, respecting both the
 * generic `agentPrefs` map and the synced legacy fields.
 */
export function resolveAgentFullAccess(
  prefs: Pick<PreferencesStore, "agentPrefs" | "codexFullAccess" | "antigravityFullAccess">,
  agentId: string,
): boolean | null {
  if (agentId === "codex") return prefs.codexFullAccess;
  if (agentId === "antigravity") return prefs.antigravityFullAccess;
  const val = prefs.agentPrefs[agentId]?.fullAccess;
  return typeof val === "boolean" ? val : null;
}

function sanitizePathList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((entry): entry is string => typeof entry === "string" && entry !== ""))];
}

function sanitizeSeenHints(value: unknown): Record<string, true> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, true> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === true) out[k] = true;
  }
  return out;
}

// Sanity bounds for persisted default size — guards against a corrupt
// localStorage entry, NOT meant to restrict what the user can save from a
// drag-resize. The user's actual resize handle allows arbitrary sizes;
// these just reject implausible values like 10 × 10 or 50_000 × 50_000.
const PREF_SIZE_MIN_W = 200;
const PREF_SIZE_MAX_W = 4000;
const PREF_SIZE_MIN_H = 120;
const PREF_SIZE_MAX_H = 3000;

export function sanitizeStoredTerminalSize(
  value: unknown,
): StoredTerminalSize | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const w = raw.w;
  const h = raw.h;
  if (typeof w !== "number" || typeof h !== "number") return null;
  if (!Number.isFinite(w) || !Number.isFinite(h)) return null;
  if (w < PREF_SIZE_MIN_W || w > PREF_SIZE_MAX_W) return null;
  if (h < PREF_SIZE_MIN_H || h > PREF_SIZE_MAX_H) return null;
  return { w: Math.round(w), h: Math.round(h) };
}

function migrateOldAgentFields(parsed: Record<string, unknown>): AgentProviderConfig {
  const oldProvider = parsed.agentProvider as string | undefined;
  const oldKey = (parsed.agentApiKey as string) ?? "";
  const oldModel = (parsed.agentModel as string) ?? "";

  const preset = getPreset(oldProvider ?? "anthropic") ?? PROVIDER_PRESETS[0];
  return {
    id: preset.id,
    name: preset.name,
    type: preset.type,
    baseURL: preset.baseURL,
    apiKey: oldKey,
    model: oldModel || preset.defaultModel,
  };
}

function loadAgentConfig(parsed: Record<string, unknown>): AgentProviderConfig {
  const raw = parsed.agentConfig;
  if (raw && typeof raw === "object" && "id" in (raw as object) && "type" in (raw as object)) {
    const cfg = raw as Record<string, unknown>;
    return {
      id: (cfg.id as string) ?? "anthropic",
      name: (cfg.name as string) ?? "Anthropic",
      type: (cfg.type as "anthropic" | "openai") ?? "anthropic",
      baseURL: (cfg.baseURL as string) ?? "",
      apiKey: "",
      model: (cfg.model as string) ?? "",
    };
  }
  // Old format — migrate (apiKey decrypted later by hydrateApiKey)
  const migrated = migrateOldAgentFields(parsed);
  return { ...migrated, apiKey: "" };
}

function loadPreferences(): SavedPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);

      let canvasBackgroundImage: string | null = null;
      if (typeof parsed.canvasBackgroundImage === "string") {
        canvasBackgroundImage = parsed.canvasBackgroundImage;
      }

      let fontSize = DEFAULT_FONT_SIZE;
      const f = parsed.terminalFontSize;
      if (typeof f === "number" && f >= 6 && f <= 24) fontSize = f;

      let fontFamily = "geist-mono";
      const ff = parsed.terminalFontFamily;
      if (typeof ff === "string" && ff.length > 0) fontFamily = ff;

      let terminalRenderer: TerminalRendererMode = "webgl";
      if (parsed.terminalRenderer === "dom") {
        terminalRenderer = "dom";
      }

      // wterm is switched off for now: its first terminals can come up
      // blank, and the shell is never told its size (SHR-93 follow-up). A
      // saved "wterm" reads as xterm until it's fixed.
      const terminalEngine: TerminalEngine = "xterm";

      let composerEnabled = false;
      if (parsed.composerEnabled === true) composerEnabled = true;

      let drawingEnabled = false;
      if (parsed.drawingEnabled === true) drawingEnabled = true;

      let browserEnabled = false;
      if (parsed.browserEnabled === true) browserEnabled = true;

      // Absent means never dismissed, which is right for both a fresh install
      // and a workspace written by a build that predates the guide.
      let onboardingDismissed = false;
      if (parsed.onboardingDismissed === true) onboardingDismissed = true;

      let summaryEnabled = false;
      if (parsed.summaryEnabled === true) summaryEnabled = true;

      let globalSearchEnabled = false;
      if (parsed.globalSearchEnabled === true) globalSearchEnabled = true;

      let petEnabled = false;
      if (parsed.petEnabled === true) petEnabled = true;

      let completionGlowEnabled = false;
      if (parsed.completionGlowEnabled === true) completionGlowEnabled = true;

      let activityHeatmapEnabled = false;
      if (parsed.activityHeatmapEnabled === true) activityHeatmapEnabled = true;

      let trackpadSwipeFocusEnabled = false;
      if (parsed.trackpadSwipeFocusEnabled === true) trackpadSwipeFocusEnabled = true;

      const worktreeCompactColumns = sanitizeWorktreeCompactColumns(
        parsed.worktreeCompactColumns,
      );

      let quitOnLastWindowClosed = false;
      if (parsed.quitOnLastWindowClosed === true) quitOnLastWindowClosed = true;

      let summaryCli: "claude" | "codex" = "claude";
      if (parsed.summaryCli === "codex") summaryCli = "codex";

      let minimumContrastRatio = DEFAULT_MIN_CONTRAST;
      const mcr = parsed.minimumContrastRatio;
      if (typeof mcr === "number" && mcr >= 1 && mcr <= 7) minimumContrastRatio = mcr;

      const cliCommands: Partial<Record<TerminalType, CliCommandConfig>> = {};
      if (parsed.cliCommands && typeof parsed.cliCommands === "object") {
        for (const [key, val] of Object.entries(parsed.cliCommands)) {
          if (val && typeof val === "object" && typeof (val as CliCommandConfig).command === "string") {
            cliCommands[key as TerminalType] = val as CliCommandConfig;
          }
        }
      }

      const agentConfig = loadAgentConfig(parsed);
      const defaultTerminalSize = sanitizeStoredTerminalSize(
        parsed.defaultTerminalSize,
      );
      const seenHints = sanitizeSeenHints(parsed.seenHints);
      const instructionsDeclined = sanitizePathList(parsed.instructionsDeclined);
      const agentApprovals = sanitizeAgentApprovals(parsed.agentApprovals);
      const agentPrefs = sanitizeAgentPrefs(parsed.agentPrefs, {
        codexFullAccess: parsed.codexFullAccess,
        antigravityFullAccess: parsed.antigravityFullAccess,
      });

      return {
        canvasBackgroundImage,
        managerBackgroundImage: typeof parsed.managerBackgroundImage === "string" && parsed.managerBackgroundImage.startsWith("tc-attachment://") ? parsed.managerBackgroundImage : null,
        managerWallpaperLook: sanitizeWallpaperLook({ ...DEFAULT_WALLPAPER_LOOK, ...parsed.managerWallpaperLook, showGrid: false }),
        chatFontScale: typeof parsed.chatFontScale === "number" ? clampChatFontScale(parsed.chatFontScale) : CHAT_FONT_SCALE_DEFAULT,
        wallpaperLook: sanitizeWallpaperLook(parsed.wallpaperLook),
        terminalFontSize: fontSize,
        terminalFontFamily: fontFamily,
        terminalRenderer,
        terminalEngine,
        composerEnabled,
        drawingEnabled,
        browserEnabled,
        onboardingDismissed,
        summaryEnabled,
        globalSearchEnabled,
        petEnabled,
        completionGlowEnabled,
        activityHeatmapEnabled,
        trackpadSwipeFocusEnabled,
        worktreeCompactColumns,
        quitOnLastWindowClosed,
        summaryCli,
        minimumContrastRatio,
        cliCommands,
        defaultTerminalSize,
        agentConfig,
        seenHints,
        instructionsDeclined,
        agentApprovals,
        codexFullAccess: typeof agentPrefs.codex?.fullAccess === "boolean" ? agentPrefs.codex.fullAccess : null,
        antigravityFullAccess: typeof agentPrefs.antigravity?.fullAccess === "boolean" ? agentPrefs.antigravity.fullAccess : null,
        agentPrefs,
        attentionPrefs: sanitizeAttentionPrefs(parsed.attentionPrefs),
        notchPrefs: sanitizeNotchPrefs(parsed.notchPrefs),
        defaultEditor: typeof parsed.defaultEditor === "string" ? parsed.defaultEditor : null,
        lastManagerAgent: typeof parsed.lastManagerAgent === "string" ? parsed.lastManagerAgent : null,
        newAgentMode: sanitizeNewAgentMode(parsed.newAgentMode),
        agentAutoCompactAt: autoCompactSetting(parsed.agentAutoCompactAt) === undefined
          ? AUTO_COMPACT_DEFAULT : parsed.agentAutoCompactAt,
        agentSleep: agentSleepSetting(parsed.agentSleep) === undefined ? AGENT_SLEEP_DEFAULT : agentSleepSetting(parsed.agentSleep)!,
      };
    }
  } catch {
  }
  return {
    canvasBackgroundImage: null,
    managerBackgroundImage: null,
    managerWallpaperLook: { ...DEFAULT_WALLPAPER_LOOK, showGrid: false },
    chatFontScale: CHAT_FONT_SCALE_DEFAULT,
    wallpaperLook: DEFAULT_WALLPAPER_LOOK,
    terminalFontSize: DEFAULT_FONT_SIZE,
    terminalFontFamily: "geist-mono",
    terminalRenderer: "webgl",
    terminalEngine: "xterm",
    composerEnabled: false,
    drawingEnabled: false,
    browserEnabled: false,
    onboardingDismissed: false,
    summaryEnabled: false,
    globalSearchEnabled: false,
    petEnabled: false,
    completionGlowEnabled: false,
    activityHeatmapEnabled: false,
    trackpadSwipeFocusEnabled: false,
    worktreeCompactColumns: DEFAULT_WORKTREE_COMPACT_COLUMNS,
    quitOnLastWindowClosed: false,
    summaryCli: "claude",
    minimumContrastRatio: DEFAULT_MIN_CONTRAST,
    cliCommands: {},
    defaultTerminalSize: null,
    agentConfig: defaultProviderConfig(),
    seenHints: {},
    instructionsDeclined: [],
    agentApprovals: {},
    codexFullAccess: null,
    antigravityFullAccess: null,
    agentPrefs: {},
    attentionPrefs: DEFAULT_ATTENTION_PREFS,
    notchPrefs: DEFAULT_NOTCH_PREFS,
    defaultEditor: null,
    lastManagerAgent: null,
    newAgentMode: "auto",
    agentAutoCompactAt: AUTO_COMPACT_DEFAULT,
    agentSleep: AGENT_SLEEP_DEFAULT,
  };
}

function savePreferences(state: SavedPrefs) {
  const stripped = { ...state, agentConfig: { ...state.agentConfig, apiKey: "" } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(stripped));
}

async function saveApiKeyToMain(apiKey: string): Promise<void> {
  if (!window.feynest?.agentKey) {
    usePreferencesStore.setState({
      apiKeyConfigured: Boolean(apiKey.trim()),
      apiKeyMaskedHint: apiKey.trim() ? "••••" : null,
    });
    return;
  }
  const status = await window.feynest.agentKey.set(apiKey);
  usePreferencesStore.setState({
    apiKeyConfigured: status.hasKey,
    apiKeyMaskedHint: status.maskedHint,
  });
}

export async function hydrateApiKey(): Promise<void> {
  const { setState } = usePreferencesStore;

  if (!window.feynest?.agentKey) {
    const legacyKey = readLegacyApiKey();
    if (legacyKey) {
      setState({
        apiKeyConfigured: true,
        apiKeyMaskedHint: "••••",
      });
    }
    setState({ apiKeyReady: true });
    return;
  }

  try {
    const legacySecure = localStorage.getItem(SECURE_API_KEY_STORAGE_KEY);
    if (legacySecure) {
      const status = await window.feynest.agentKey.migrateLegacy(legacySecure);
      // Only remove legacy storage once migration succeeded in main.
      localStorage.removeItem(SECURE_API_KEY_STORAGE_KEY);
      setState({
        apiKeyConfigured: status.hasKey,
        apiKeyMaskedHint: status.maskedHint,
        apiKeyReady: true,
      });
      return;
    }

    const legacyPlain = readLegacyApiKey();
    if (legacyPlain) {
      const status = await window.feynest.agentKey.migrateLegacy(PLAINTEXT_FALLBACK_PREFIX + legacyPlain);
      savePreferences(getSaveState(usePreferencesStore.getState()));
      setState({
        apiKeyConfigured: status.hasKey,
        apiKeyMaskedHint: status.maskedHint,
        apiKeyReady: true,
      });
      return;
    }

    // Close one-time migration permanently when no legacy key exists.
    const status = await window.feynest.agentKey.migrateLegacy("");
    setState({
      apiKeyConfigured: status.hasKey,
      apiKeyMaskedHint: status.maskedHint,
    });
  } catch (error) {
    // Do NOT delete legacy localStorage on transient failures (e.g. locked keychain).
    console.warn("[preferences] agent API key hydration failed", error);
  }

  setState({ apiKeyReady: true });
}

function readLegacyApiKey(): string {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return "";
    const parsed = JSON.parse(raw);
    return (parsed.agentConfig?.apiKey as string) ?? (parsed.agentApiKey as string) ?? "";
  } catch {
    return "";
  }
}

function getSaveState(state: PreferencesStore): SavedPrefs {
  return {
    canvasBackgroundImage: state.canvasBackgroundImage,
    managerBackgroundImage: state.managerBackgroundImage,
    managerWallpaperLook: state.managerWallpaperLook,
    chatFontScale: state.chatFontScale,
    wallpaperLook: state.wallpaperLook,
    terminalFontSize: state.terminalFontSize,
    terminalFontFamily: state.terminalFontFamily,
    terminalRenderer: state.terminalRenderer,
    terminalEngine: state.terminalEngine,
    composerEnabled: state.composerEnabled,
    drawingEnabled: state.drawingEnabled,
    browserEnabled: state.browserEnabled,
    onboardingDismissed: state.onboardingDismissed,
    summaryEnabled: state.summaryEnabled,
    globalSearchEnabled: state.globalSearchEnabled,
    petEnabled: state.petEnabled,
    completionGlowEnabled: state.completionGlowEnabled,
    activityHeatmapEnabled: state.activityHeatmapEnabled,
    trackpadSwipeFocusEnabled: state.trackpadSwipeFocusEnabled,
    worktreeCompactColumns: state.worktreeCompactColumns,
    quitOnLastWindowClosed: state.quitOnLastWindowClosed,
    summaryCli: state.summaryCli,
    minimumContrastRatio: state.minimumContrastRatio,
    cliCommands: state.cliCommands,
    defaultTerminalSize: state.defaultTerminalSize,
    agentConfig: state.agentConfig,
    seenHints: state.seenHints,
    instructionsDeclined: state.instructionsDeclined,
    agentApprovals: state.agentApprovals,
    codexFullAccess: state.codexFullAccess,
    antigravityFullAccess: state.antigravityFullAccess,
    agentPrefs: state.agentPrefs,
    attentionPrefs: state.attentionPrefs,
    notchPrefs: state.notchPrefs,
    defaultEditor: state.defaultEditor,
    lastManagerAgent: state.lastManagerAgent,
    newAgentMode: state.newAgentMode,
    agentAutoCompactAt: state.agentAutoCompactAt,
    agentSleep: state.agentSleep,
  };
}

const initialPrefs = loadPreferences();

export const usePreferencesStore = create<PreferencesStore>((set, get) => ({
  canvasBackgroundImage: initialPrefs.canvasBackgroundImage,
  managerBackgroundImage: initialPrefs.managerBackgroundImage,
  managerWallpaperLook: initialPrefs.managerWallpaperLook,
  chatFontScale: initialPrefs.chatFontScale,
  wallpaperLook: initialPrefs.wallpaperLook,
  terminalFontSize: initialPrefs.terminalFontSize,
  terminalFontFamily: initialPrefs.terminalFontFamily,
  terminalRenderer: initialPrefs.terminalRenderer,
  terminalEngine: initialPrefs.terminalEngine,
  composerEnabled: initialPrefs.composerEnabled,
  drawingEnabled: initialPrefs.drawingEnabled,
  browserEnabled: initialPrefs.browserEnabled,
  onboardingDismissed: initialPrefs.onboardingDismissed,
  summaryEnabled: initialPrefs.summaryEnabled,
  globalSearchEnabled: initialPrefs.globalSearchEnabled,
  petEnabled: initialPrefs.petEnabled,
  completionGlowEnabled: initialPrefs.completionGlowEnabled,
  activityHeatmapEnabled: initialPrefs.activityHeatmapEnabled,
  trackpadSwipeFocusEnabled: initialPrefs.trackpadSwipeFocusEnabled,
  worktreeCompactColumns: initialPrefs.worktreeCompactColumns,
  quitOnLastWindowClosed: initialPrefs.quitOnLastWindowClosed,
  summaryCli: initialPrefs.summaryCli,
  minimumContrastRatio: initialPrefs.minimumContrastRatio,
  cliCommands: initialPrefs.cliCommands,
  defaultTerminalSize: initialPrefs.defaultTerminalSize,
  agentConfig: initialPrefs.agentConfig,
  apiKeyReady: false,
  apiKeyConfigured: false,
  apiKeyMaskedHint: null,
  seenHints: initialPrefs.seenHints,
  instructionsDeclined: initialPrefs.instructionsDeclined,
  agentApprovals: initialPrefs.agentApprovals,
  codexFullAccess: initialPrefs.codexFullAccess,
  antigravityFullAccess: initialPrefs.antigravityFullAccess,
  agentPrefs: initialPrefs.agentPrefs,
  setAgentFullAccess: (agentId, value) => {
    const prev = get();
    const current = resolveAgentFullAccess(prev, agentId);
    if (current === value && prev.agentPrefs[agentId]?.fullAccess === value) return;
    const agentPrefs = { ...prev.agentPrefs, [agentId]: { ...prev.agentPrefs[agentId], fullAccess: value } };
    const patch: Partial<PreferencesStore> = {
      agentPrefs,
      ...(agentId === "codex" ? { codexFullAccess: value } : {}),
      ...(agentId === "antigravity" ? { antigravityFullAccess: value } : {}),
    };
    set(patch);
    savePreferences(getSaveState({ ...get(), ...patch }));
  },
  setCodexFullAccess: (codexFullAccess) => {
    get().setAgentFullAccess("codex", codexFullAccess);
  },
  setAntigravityFullAccess: (antigravityFullAccess) => {
    get().setAgentFullAccess("antigravity", antigravityFullAccess);
  },
  attentionPrefs: initialPrefs.attentionPrefs,
  notchPrefs: initialPrefs.notchPrefs,
  defaultEditor: initialPrefs.defaultEditor,
  lastManagerAgent: initialPrefs.lastManagerAgent,
  setLastManagerAgent: (lastManagerAgent) => {
    if (get().lastManagerAgent === lastManagerAgent) return;
    set({ lastManagerAgent });
    savePreferences(getSaveState({ ...get(), lastManagerAgent }));
  },
  newAgentMode: initialPrefs.newAgentMode,
  agentAutoCompactAt: initialPrefs.agentAutoCompactAt,
  agentSleep: initialPrefs.agentSleep,
  setAgentSleep: (value) => {
    const agentSleep = agentSleepSetting(value);
    if (agentSleep === undefined) return;
    set({ agentSleep });
    savePreferences(getSaveState({ ...get(), agentSleep }));
  },
  setAgentAutoCompactAt: (value) => {
    const agentAutoCompactAt = autoCompactSetting(value);
    if (agentAutoCompactAt === undefined) return;
    set({ agentAutoCompactAt });
    savePreferences(getSaveState({ ...get(), agentAutoCompactAt }));
  },
  setNewAgentMode: (newAgentMode) => {
    set({ newAgentMode });
    savePreferences(getSaveState({ ...get(), newAgentMode }));
  },
  setDefaultEditor: (defaultEditor) => {
    set({ defaultEditor });
    savePreferences(getSaveState({ ...get(), defaultEditor }));
  },
  setAttentionPrefs: (change) => {
    const attentionPrefs = sanitizeAttentionPrefs({ ...get().attentionPrefs, ...change });
    set({ attentionPrefs });
    savePreferences(getSaveState({ ...get(), attentionPrefs }));
  },
  setNotchPrefs: (change) => {
    const notchPrefs = sanitizeNotchPrefs({ ...get().notchPrefs, ...change });
    set({ notchPrefs });
    savePreferences(getSaveState({ ...get(), notchPrefs }));
  },

  setManagerBackgroundImage: (url) => {
    if (url !== null && !url.startsWith("tc-attachment://")) return;
    set({ managerBackgroundImage: url });
    savePreferences(getSaveState(get()));
  },
  setManagerWallpaperLook: (change) => {
    set({ managerWallpaperLook: sanitizeWallpaperLook({ ...get().managerWallpaperLook, ...change, showGrid: false }) });
    savePreferences(getSaveState(get()));
  },
  setChatFontScale: (value) => {
    const chatFontScale = clampChatFontScale(value);
    if (get().chatFontScale === chatFontScale) return;
    set({ chatFontScale });
    savePreferences(getSaveState({ ...get(), chatFontScale }));
  },
  stepChatFontScale: (direction) => {
    const delta = direction === "in" ? CHAT_FONT_SCALE_STEP : -CHAT_FONT_SCALE_STEP;
    get().setChatFontScale(get().chatFontScale + delta);
  },
  resetChatFontScale: () => {
    get().setChatFontScale(CHAT_FONT_SCALE_DEFAULT);
  },
  setWallpaperLook: (change) => {
    const wallpaperLook = sanitizeWallpaperLook({ ...get().wallpaperLook, ...change });
    set({ wallpaperLook });
    savePreferences(getSaveState({ ...get(), wallpaperLook }));
  },
  setCanvasBackgroundImage: (url) => {
    set({ canvasBackgroundImage: url });
    savePreferences(getSaveState({ ...get(), canvasBackgroundImage: url }));
  },
  setMinimumContrastRatio: (value) => {
    const clamped = Math.round(Math.max(1, Math.min(7, value)) * 10) / 10;
    set({ minimumContrastRatio: clamped });
    savePreferences(getSaveState({ ...get(), minimumContrastRatio: clamped }));
  },
  setTerminalFontSize: (value) => {
    const clamped = Math.max(6, Math.min(24, Math.round(value)));
    set({ terminalFontSize: clamped });
    savePreferences(getSaveState({ ...get(), terminalFontSize: clamped }));
  },
  setTerminalFontFamily: (fontId) => {
    set({ terminalFontFamily: fontId });
    savePreferences(getSaveState({ ...get(), terminalFontFamily: fontId }));
  },
  setTerminalRenderer: (mode) => {
    set({ terminalRenderer: mode });
    savePreferences(getSaveState({ ...get(), terminalRenderer: mode }));
  },
  setTerminalEngine: (engine) => {
    set({ terminalEngine: engine });
    savePreferences(getSaveState({ ...get(), terminalEngine: engine }));
  },
  setComposerEnabled: (value) => {
    set({ composerEnabled: value });
    savePreferences(getSaveState({ ...get(), composerEnabled: value }));
  },
  setDrawingEnabled: (value) => {
    set({ drawingEnabled: value });
    savePreferences(getSaveState({ ...get(), drawingEnabled: value }));
  },
  setBrowserEnabled: (value) => {
    set({ browserEnabled: value });
    savePreferences(getSaveState({ ...get(), browserEnabled: value }));
  },
  setOnboardingDismissed: (value) => {
    set({ onboardingDismissed: value });
    savePreferences(getSaveState({ ...get(), onboardingDismissed: value }));
  },
  setSummaryEnabled: (value) => {
    set({ summaryEnabled: value });
    savePreferences(getSaveState({ ...get(), summaryEnabled: value }));
  },
  setGlobalSearchEnabled: (value) => {
    set({ globalSearchEnabled: value });
    savePreferences(getSaveState({ ...get(), globalSearchEnabled: value }));
  },
  setPetEnabled: (value) => {
    set({ petEnabled: value });
    savePreferences(getSaveState({ ...get(), petEnabled: value }));
  },
  setCompletionGlowEnabled: (value) => {
    set({ completionGlowEnabled: value });
    savePreferences(getSaveState({ ...get(), completionGlowEnabled: value }));
  },
  setActivityHeatmapEnabled: (value) => {
    set({ activityHeatmapEnabled: value });
    savePreferences(getSaveState({ ...get(), activityHeatmapEnabled: value }));
  },
  setTrackpadSwipeFocusEnabled: (value) => {
    set({ trackpadSwipeFocusEnabled: value });
    savePreferences(getSaveState({ ...get(), trackpadSwipeFocusEnabled: value }));
  },
  setWorktreeCompactColumns: (value) => {
    const sanitized = sanitizeWorktreeCompactColumns(value);
    set({ worktreeCompactColumns: sanitized });
    savePreferences(getSaveState({ ...get(), worktreeCompactColumns: sanitized }));
  },
  setQuitOnLastWindowClosed: (value) => {
    set({ quitOnLastWindowClosed: value });
    savePreferences(getSaveState({ ...get(), quitOnLastWindowClosed: value }));
    window.feynest?.app.setQuitOnLastWindowClosed(value);
  },
  setSummaryCli: (value) => {
    set({ summaryCli: value });
    savePreferences(getSaveState({ ...get(), summaryCli: value }));
  },
  setCli: (type, config) => {
    const current = { ...get().cliCommands };
    if (config) {
      current[type] = config;
    } else {
      delete current[type];
    }
    set({ cliCommands: current });
    savePreferences(getSaveState({ ...get(), cliCommands: current }));
  },
  setAgentConfig: (config) => {
    const sanitized = { ...config, apiKey: "" };
    set({ agentConfig: sanitized });
    savePreferences(getSaveState({ ...get(), agentConfig: sanitized }));
    void saveApiKeyToMain(config.apiKey).catch((err) =>
      console.warn("[preferences] could not update agent API key", err),
    );
  },
  patchAgentConfig: (patch) => {
    const current = get().agentConfig;
    const { apiKey, ...rest } = patch;
    const updated = { ...current, ...rest, apiKey: "" };
    set({ agentConfig: updated });
    savePreferences(getSaveState({ ...get(), agentConfig: updated }));
    if (apiKey !== undefined) {
      void saveApiKeyToMain(apiKey).catch((err) =>
        console.warn("[preferences] could not update agent API key", err),
      );
    }
  },
  saveAgentApiKey: async (apiKey) => {
    const updated = { ...get().agentConfig, apiKey: "" };
    set({ agentConfig: updated });
    savePreferences(getSaveState({ ...get(), agentConfig: updated }));
    await saveApiKeyToMain(apiKey);
  },
  clearAgentApiKey: async () => {
    const updated = { ...get().agentConfig, apiKey: "" };
    set({ agentConfig: updated });
    savePreferences(getSaveState({ ...get(), agentConfig: updated }));
    await saveApiKeyToMain("");
  },
  setDefaultTerminalSize: (size) => {
    const sanitized = size === null ? null : sanitizeStoredTerminalSize(size);
    set({ defaultTerminalSize: sanitized });
    savePreferences(
      getSaveState({ ...get(), defaultTerminalSize: sanitized }),
    );
  },
  markHintSeen: (hintId) => {
    const current = get().seenHints;
    if (current[hintId]) return;
    const next = { ...current, [hintId]: true as const };
    set({ seenHints: next });
    savePreferences(getSaveState({ ...get(), seenHints: next }));
  },
  declineInstructions: (projectPath) => {
    const current = get().instructionsDeclined;
    if (current.includes(projectPath)) return;
    const next = [...current, projectPath];
    set({ instructionsDeclined: next });
    savePreferences(getSaveState({ ...get(), instructionsDeclined: next }));
  },
  setAgentApproval: (projectPath, choice) => {
    const next = { ...get().agentApprovals, [projectPath]: choice };
    set({ agentApprovals: next });
    savePreferences(getSaveState({ ...get(), agentApprovals: next }));
  },
}));

// Sync the persisted value to the main process once on startup so a user
// who flipped the toggle in a previous session keeps that behavior on the
// very first window-close of this session. Guarded because this module is
// also imported in Node-based unit tests where `window` is not defined.
if (typeof window !== "undefined") {
  window.feynest?.app.setQuitOnLastWindowClosed?.(initialPrefs.quitOnLastWindowClosed);

}
