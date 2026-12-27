import { createPortal } from "react-dom";
import { focusInitialDialogTarget, trapDialogTabKey } from "./ui/ConfirmDialog";
import { useDismissLayer, isTargetInsideLayerOrAbove } from "./ui/dismissStack";
import { AUTO_COMPACT_CHOICES } from "../../shared/auto-compact";
import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { Button, Dropdown, Switch } from "./ui/parts";
import { useLocaleStore } from "../stores/localeStore";
import { useThemeStore } from "../stores/themeStore";
import { AGENT_SLEEP_CHOICES, usePreferencesStore } from "../stores/preferencesStore";
import { checkForUpdates } from "../stores/updaterStore";
import { WALLPAPER_LIMITS, type WallpaperLook } from "../canvas/wallpaper";
import { WallpaperLayers } from "../canvas/WallpaperLayers";
import { PROVIDER_PRESETS, getPreset } from "../agentProviders";
import { AccountsSettings } from "./AccountsSettings";
import { HarnessProfilesSettings } from "./HarnessProfilesSettings";
import { CustomAgentsSettings } from "./CustomAgentsSettings";
import { WorkerServiceSettings } from "./WorkerServiceSettings";
import type { TerminalType } from "../types";
import {
  useShortcutStore,
  formatShortcut,
  eventToShortcut,
  type ShortcutMap,
} from "../stores/shortcutStore";
import {
  useSettingsModalStore,
  type SettingsTab,
} from "../stores/settingsModalStore";
import { useT } from "../i18n/useT";
import { FONT_REGISTRY } from "../terminal/fontRegistry";
import { loadFont } from "../terminal/fontLoader";
import { useNotificationStore } from "../stores/notificationStore";
import { useUpdaterStore } from "../stores/updaterStore";
import { useIdentityManagerStore } from "../stores/identityManagerStore";
import { useChatInputOverrideStore } from "../stores/chatInputOverrideStore";
import { useEditorStore, watchEditors } from "../stores/editorStore";
import { orderEditors } from "../../shared/editors";
import { ConfirmDialog } from "./ui/ConfirmDialog";
import { PhoneSettings } from "./PhoneSettings";
import { AlwaysOnHostSettings } from "./AlwaysOnHostSettings";
import { PlanAccountSettings } from "./PlanAccountSettings";
import { BrowserLoginsSettings } from "./BrowserLoginsSettings";
import type { BrowserObservationSummary } from "../../shared/browser-observation";

const platform = window.feynest?.app.platform ?? "darwin";
const isMac = platform === "darwin";

const MONO_STYLE = { fontFamily: '"Geist Mono", monospace' } as const;

interface Props {
  onClose: () => void;
}

type Tab = SettingsTab;

const SectionHeader = ({
  title,
  subtitle,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
}) => (
  <div className="mb-6 flex flex-col gap-1">
    <h3 className="tc-title">{title}</h3>
    {subtitle && <p className="tc-meta">{subtitle}</p>}
  </div>
);

// Shortcut groups make the keybinding list scannable instead of an
// undifferentiated stack of fifteen rows. Order within a group is by
// frequency (most-used first); group order itself goes from broad
// (workspace, navigation) to narrow (overlays).
const SHORTCUT_GROUPS: Array<{
  eyebrowKey: string;
  items: { key: keyof ShortcutMap; labelKey: string }[];
}> = [
  {
    eyebrowKey: "settings_shortcut_group_workspace",
    items: [
      { key: "addProject", labelKey: "shortcut_add_project" },
      { key: "saveWorkspace", labelKey: "shortcut_save_workspace" },
      { key: "saveWorkspaceAs", labelKey: "shortcut_save_workspace_as" },
    ],
  },
  {
    eyebrowKey: "settings_shortcut_group_navigation",
    items: [
      { key: "cycleFocusLevel", labelKey: "shortcut_cycle_focus_level" },
      { key: "nextTerminal", labelKey: "shortcut_next_terminal" },
      { key: "prevTerminal", labelKey: "shortcut_prev_terminal" },
      { key: "clearFocus", labelKey: "shortcut_clear_focus" },
    ],
  },
  {
    eyebrowKey: "settings_shortcut_group_terminal",
    items: [
      { key: "newTerminal", labelKey: "shortcut_new_terminal" },
      {
        key: "renameTerminalTitle",
        labelKey: "shortcut_rename_terminal_title",
      },
      { key: "closeFocused", labelKey: "shortcut_close_focused" },
      { key: "toggleStarFocused", labelKey: "shortcut_toggle_star_focused" },
      { key: "openTerminalFind", labelKey: "shortcut_open_terminal_find" },
    ],
  },
  {
    eyebrowKey: "settings_shortcut_group_panels",
    items: [
      { key: "toggleRightPanel", labelKey: "shortcut_toggle_right_panel" },
      { key: "toggleUsageOverlay", labelKey: "shortcut_toggle_usage_overlay" },
      {
        key: "toggleSessionsOverlay",
        labelKey: "shortcut_toggle_sessions_overlay",
      },
      {
        key: "toggleActivityHeatmap",
        labelKey: "shortcut_toggle_activity_heatmap",
      },
      { key: "commandPalette", labelKey: "shortcut_command_palette" },
      {
        key: "toggleSnapshotHistory",
        labelKey: "shortcut_toggle_snapshot_history",
      },
      { key: "toggleHub", labelKey: "shortcut_toggle_hub" },
      { key: "toggleManagerChat", labelKey: "shortcut_toggle_manager_chat" },
      { key: "toggleWorkdeskView", labelKey: "shortcut_toggle_workdesk_view" },
    ],
  },
  {
    eyebrowKey: "settings_shortcut_group_canvases",
    items: [
      { key: "nextCanvas", labelKey: "shortcut_next_canvas" },
      { key: "prevCanvas", labelKey: "shortcut_prev_canvas" },
      { key: "openCanvasManager", labelKey: "shortcut_open_canvas_manager" },
    ],
  },
];

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <div className="tc-eyebrow" style={MONO_STYLE}>
      {children}
    </div>
  );
}

// One settings row: label (+ optional description) on the left, control
// on the right. Items inherit the gap from the section, so this never
// owns vertical spacing — keeps every section's rhythm consistent.
function SettingsRow({
  label,
  description,
  children,
  align = "center",
  stacked = false,
}: {
  label: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  align?: "center" | "start";
  stacked?: boolean;
}) {
  return (
    <div
      className={`flex justify-between ${stacked ? "flex-col gap-3" : "gap-6"} ${
        stacked || align === "start" ? "items-start" : "items-center"
      }`}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <span className="tc-body-sm text-[var(--text-primary)]">{label}</span>
        {description && <span className="tc-meta">{description}</span>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function OnOffSegment({
  value,
  onChange,
  disabled,
}: {
  value: boolean;
  onChange: (next: boolean) => void;
  disabled?: { on?: boolean; off?: boolean };
}) {
  const t = useT();
  // Turning it the other way is what can be disabled.
  const locked = value ? disabled?.off : disabled?.on;
  return <Switch checked={value} onChange={onChange} disabled={locked} label={value ? t.setting_on : t.setting_off} />;
}

/** Which editor "Open in" offers first (T20). Nothing to choose from, nothing shown. */
function DefaultEditorRow() {
  const t = useT();
  const editors = useEditorStore((s) => s.editors);
  const defaultEditor = usePreferencesStore((s) => s.defaultEditor);
  const setDefaultEditor = usePreferencesStore((s) => s.setDefaultEditor);
  useEffect(() => watchEditors(), []);
  const current = orderEditors(editors, defaultEditor)[0];
  if (!current) return null;
  return (
    <SettingsRow label={t["editor.defaultLabel"]} description={t["editor.defaultHint"]}>
      <Dropdown
        size="md"
        width={180}
        label={t["editor.defaultLabel"]}
        value={current.id}
        options={editors.map((editor) => ({ value: editor.id, label: editor.name }))}
        onChange={setDefaultEditor}
      />
    </SettingsRow>
  );
}

function ChoiceSegment<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (next: T) => void;
}) {
  return (
    <div className="tc-seg">
      {options.map((opt) => (
        <button key={opt.value} type="button" aria-pressed={opt.value === value} onClick={() => onChange(opt.value)}>
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function TextInput({
  value,
  onChange,
  placeholder,
  type = "text",
  width = 220,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  type?: "text" | "password";
  width?: number;
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      style={{ ...MONO_STYLE, width }}
      className="rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none transition-colors duration-quick focus:border-[var(--accent)] focus:bg-[var(--surface)]"
    />
  );
}

function SliderControl({
  min,
  max,
  step,
  value,
  onChange,
  format,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (next: number) => void;
  format: (v: number) => string;
}) {
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-32 accent-[var(--accent)]"
      />
      <span
        className="w-12 text-right text-[12px] text-[var(--text-metadata)] tabular-nums"
        style={MONO_STYLE}
      >
        {format(value)}
      </span>
    </div>
  );
}

/**
 * The wallpaper's dim, blur, bottom fade and grid dots, with a small
 * preview of the canvas under them (the pill outlined where it sits).
 */
function WallpaperControls({
  image,
  look,
  onChange,
  manager = false,
}: {
  manager?: boolean;
  image: string;
  look: WallpaperLook;
  onChange: (change: Partial<WallpaperLook>) => void;
}) {
  const t = useT();
  const previewWidth = 240;
  const percent = (v: number) => `${Math.round(v)}%`;
  return (
    <>
      <div
        className="relative isolate overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)]"
        style={{ width: previewWidth, aspectRatio: "16 / 10" }}
        aria-label={manager ? t.manager_appearance : t.wallpaper_preview}
        role="img"
      >
        <WallpaperLayers image={image} look={look} scale={previewWidth / Math.max(window.innerWidth, 1)} />
        {!manager && look.showGrid && (
          <div
            className="absolute inset-0"
            // Finer than the canvas's: the same dots shrunk to the preview's size.
            style={{ backgroundImage: "radial-gradient(color-mix(in srgb, var(--border) 70%, transparent) 0.4px, transparent 0.5px)", backgroundSize: "4px 4px" }}
          />
        )}
        <div className="absolute bottom-[7%] left-1/2 h-[10%] w-[52%] -translate-x-1/2 rounded-md border border-[var(--border-hover)] bg-[color-mix(in_srgb,var(--surface)_70%,transparent)]" />
      </div>
      <SettingsRow label={t.wallpaper_dim} description={t.wallpaper_dim_desc}>
        <SliderControl min={WALLPAPER_LIMITS.dim.min} max={WALLPAPER_LIMITS.dim.max} step={1} value={look.dim} onChange={(dim) => onChange({ dim })} format={percent} />
      </SettingsRow>
      <SettingsRow label={t.wallpaper_blur}>
        <SliderControl
          min={WALLPAPER_LIMITS.blur.min}
          max={WALLPAPER_LIMITS.blur.max}
          step={1}
          value={look.blur}
          onChange={(blur) => onChange({ blur })}
          format={(v) => (v <= 0 ? t.setting_off : `${Math.round(v)}px`)}
        />
      </SettingsRow>
      <SettingsRow label={t.wallpaper_fade} description={t.wallpaper_fade_desc}>
        <SliderControl
          min={WALLPAPER_LIMITS.fadeStrength.min}
          max={WALLPAPER_LIMITS.fadeStrength.max}
          step={1}
          value={look.fadeStrength}
          onChange={(fadeStrength) => onChange({ fadeStrength })}
          format={(v) => (v <= 0 ? t.setting_off : percent(v))}
        />
      </SettingsRow>
      {look.fadeStrength > 0 && (
        <SettingsRow label={t.wallpaper_fade_height} description={t.wallpaper_fade_height_desc}>
          <SliderControl
            min={WALLPAPER_LIMITS.fadeHeight.min}
            max={WALLPAPER_LIMITS.fadeHeight.max}
            step={1}
            value={look.fadeHeight}
            onChange={(fadeHeight) => onChange({ fadeHeight })}
            format={percent}
          />
        </SettingsRow>
      )}
      {!manager && <SettingsRow label={t.wallpaper_grid} description={t.wallpaper_grid_desc}>
        <OnOffSegment value={look.showGrid} onChange={(showGrid) => onChange({ showGrid })} />
      </SettingsRow>}
    </>
  );
}

function ShortcutChip({
  value,
  isRecording,
  onClick,
  conflict,
}: {
  value: string;
  isRecording: boolean;
  onClick: () => void;
  conflict: boolean;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      {conflict && (
        <span className="text-[11px] text-[var(--red)]">
          {t.shortcuts_conflict}
        </span>
      )}
      <button
        type="button"
        className={`tc-kbd min-w-[120px] justify-center ${
          isRecording
            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
            : ""
        }`}
        onClick={onClick}
      >
        {isRecording ? t.shortcuts_press_hint : formatShortcut(value, isMac)}
      </button>
    </div>
  );
}

function UpdateStatusLine({ appVersion }: { appVersion: string | null }) {
  const t = useT();
  const { status, downloadPercent, errorMessage, checked } = useUpdaterStore();
  const upToDate = status === "idle" && checked === "up-to-date";
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    if (status !== "ready") setRestarting(false);
  }, [status]);

  // A newer version shows as downloading, then ready; anything else as
  // "Up to date" or "Couldn't check", the same as the update dialog.
  const handleCheck = useCallback(() => {
    void checkForUpdates();
  }, []);

  const handleInstall = useCallback(() => {
    if (restarting) return;
    setRestarting(true);
    window.feynest.updater.install();
  }, [restarting]);

  let statusEl: ReactNode = (
    <button
      type="button"
      className="text-[11px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] transition-colors duration-quick"
      onClick={handleCheck}
    >
      {t.update_check}
    </button>
  );
  if (upToDate) {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_up_to_date}
      </span>
    );
  } else if (status === "idle" && (checked === "failed" || checked === "misplaced")) {
    statusEl = (
      <button
        type="button"
        className="text-[11px] text-[var(--amber)] hover:text-[var(--text-primary)] transition-colors"
        onClick={handleCheck}
        title={checked === "misplaced" ? t.update_modal_misplaced_hint : t.update_modal_check_failed_hint}
      >
        {checked === "misplaced" ? t.update_misplaced_short : t.update_check_failed_short}
      </button>
    );
  } else if (status === "checking") {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_checking_short}
      </span>
    );
  } else if (status === "downloading") {
    statusEl = (
      <span className="text-[11px] text-[var(--text-muted)]" aria-live="polite">
        {t.update_downloading_short(downloadPercent)}
      </span>
    );
  } else if (status === "ready") {
    statusEl = (
      <button
        type="button"
        disabled={restarting}
        className="rounded-md bg-[var(--accent)] px-2 py-1 text-[11px] font-medium leading-none text-[var(--accent-foreground)] transition-all duration-quick hover:brightness-110 disabled:opacity-50"
        onClick={handleInstall}
      >
        {t.update_restart_short}
      </button>
    );
  } else if (status === "error") {
    statusEl = (
      <button
        type="button"
        className="text-[11px] text-[var(--amber)] hover:text-[var(--text-primary)] transition-colors"
        onClick={handleCheck}
        title={errorMessage ?? t.update_error}
      >
        {t.update_error}
      </button>
    );
  }

  return (
    <div className="flex items-center justify-between gap-3 px-3 pb-3 pt-3 border-t border-[var(--border)]">
      {/* The version never truncates. It is nine characters, it is the one
          thing on this row someone came here to read, and "v0.39.…" answers
          nothing. The status control beside it is the flexible half. */}
      <span className="shrink-0 whitespace-nowrap text-[11px] tabular-nums text-[var(--text-secondary)]">
        Feynest {appVersion ?? "?"}
      </span>
      <div className="min-w-0 whitespace-nowrap text-right text-[11px]">{statusEl}</div>
    </div>
  );
}

const AGENT_TYPES = [
  "claude",
  "codex",
  "kimi",
  "antigravity",
  "opencode",
  "wuu",
] as const;

type ValidateResult =
  | { ok: true; resolvedPath: string; version: string | null }
  | { ok: false; error: string };

function CliToolsList() {
  const t = useT();
  const { cliCommands, setCli } = usePreferencesStore();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [statuses, setStatuses] = useState<
    Record<string, ValidateResult | null>
  >({});

  useEffect(() => {
    for (const agent of AGENT_TYPES) {
      const command = cliCommands[agent]?.command ?? agent;
      setStatuses((prev) => ({ ...prev, [agent]: null }));
      window.feynest.cli.validateCommand(command).then((result) => {
        setStatuses((prev) => ({ ...prev, [agent]: result }));
      });
    }
  }, []);

  const handleValidate = (agent: TerminalType) => {
    const command =
      drafts[agent]?.trim() || cliCommands[agent]?.command || agent;
    setStatuses((prev) => ({ ...prev, [agent]: null }));
    window.feynest.cli.validateCommand(command).then((result) => {
      setStatuses((prev) => ({ ...prev, [agent]: result }));
    });
  };

  const handleSave = (agent: TerminalType) => {
    const command = drafts[agent]?.trim();
    if (command) {
      setCli(agent, { command, args: [] });
    } else {
      setCli(agent, null);
    }
    handleValidate(agent);
  };

  return (
    <div className="flex flex-col">
      <p className="tc-meta mb-3">{t.agent_default_hint}</p>
      <div className="overflow-hidden rounded-md border border-[var(--border)]">
        {AGENT_TYPES.map((agent, idx) => {
          const status = statuses[agent] ?? null;
          const saved = cliCommands[agent]?.command;
          const draft = drafts[agent] ?? saved ?? "";
          return (
            <div
              key={agent}
              className={`flex items-center gap-3 px-3 py-2 ${
                idx > 0 ? "border-t border-[var(--border)]" : ""
              }`}
            >
              <span
                className="w-16 shrink-0 text-[12px] text-[var(--text-secondary)] capitalize tracking-tight"
                style={MONO_STYLE}
              >
                {agent}
              </span>

              <input
                type="text"
                className="flex-1 min-w-0 px-2 py-1 rounded-md text-[12px] bg-[var(--surface)]/60 border border-transparent text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors duration-quick"
                style={MONO_STYLE}
                placeholder={
                  status?.ok
                    ? t.agent_command_placeholder(status.resolvedPath)
                    : agent
                }
                value={draft}
                onChange={(e) =>
                  setDrafts((prev) => ({ ...prev, [agent]: e.target.value }))
                }
                onBlur={() => handleSave(agent)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSave(agent);
                }}
              />

              <button
                type="button"
                className="px-2 py-1 rounded-md text-[11px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-quick shrink-0"
                onClick={() => handleValidate(agent)}
              >
                {t.agent_validate}
              </button>

              <span
                className={`flex items-center gap-1.5 shrink-0 min-w-[100px] justify-end text-[11px] ${
                  status === null
                    ? "text-[var(--text-muted)]"
                    : status.ok
                      ? "text-[var(--green)]"
                      : "text-[var(--text-muted)]"
                }`}
                style={MONO_STYLE}
              >
                <span
                  className={`inline-flex h-1.5 w-1.5 rounded-full shrink-0 ${
                    status === null
                      ? "bg-[var(--text-faint)] animate-pulse"
                      : status.ok
                        ? "bg-[var(--green)]"
                        : "bg-[var(--text-faint)]"
                  }`}
                />
                {status === null
                  ? t.agent_status_checking
                  : status.ok
                    ? t.agent_status_found(status.version ?? "unknown")
                    : t.agent_status_not_found}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ProviderDropdown({
  value,
  onChange,
}: {
  value: string;
  onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current =
    PROVIDER_PRESETS.find((p) => p.id === value) ?? PROVIDER_PRESETS[0];

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div ref={ref} className="relative w-[220px]">
      <button
        type="button"
        className="w-full flex items-center justify-between rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]"
        onClick={() => setOpen((v) => !v)}
      >
        <span>{current.name}</span>
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.4"
          strokeLinecap="round"
          className={`transition-transform duration-quick ${open ? "rotate-180" : ""}`}
        >
          <path d="M2 3.5L5 6.5L8 3.5" />
        </svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-full max-h-52 overflow-auto rounded-md border border-[var(--border)] bg-[var(--bg)] shadow-lg z-20 tc-enter-fade-quick">
          {PROVIDER_PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`w-full text-left px-3 py-1.5 text-[12px] transition-colors duration-quick ${
                p.id === value
                  ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
              }`}
              onClick={() => {
                onChange(p.id);
                setOpen(false);
              }}
            >
              {p.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const TAB_LABEL_KEYS: Record<Tab, string> = {
  general: "settings_general",
  account: "settings_account",
  appearance: "settings_appearance",
  features: "settings_features",
  phone: "settings_phone",
  host: "settings_host",
  browser: "settings_browser",
  agent: "settings_agent",
  shortcuts: "settings_shortcuts",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/**
 * What the browser sensor has written, and the button that deletes it.
 *
 * This exists because the app records what the user browses and, until it did,
 * offered no way to see how much or to erase any of it. An app that watches a
 * browser and cannot answer "what do you have on me" is asking for trust it has
 * not earned — so the number is shown before the button that acts on it, and
 * the confirmation says what erasing costs (agents lose the ability to answer
 * about past pages) and what it does not touch (profiles and their sign-ins).
 */
function BrowserActivityRow() {
  const t = useT();
  const notify = useNotificationStore((s) => s.notify);
  const [summary, setSummary] = useState<BrowserObservationSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [erasing, setErasing] = useState(false);

  const refresh = useCallback(() => {
    window.feynest?.browser?.observationSummary?.()
      .then(setSummary)
      // A summary that cannot be read is reported as nothing recorded rather
      // than as an error: the row is a description, and a broken description
      // must not become a modal the user has to dismiss to reach Settings.
      .catch(() => setSummary({ profiles: [], totalEntries: 0, totalBytes: 0 }));
  }, []);

  useEffect(refresh, [refresh]);

  const entries = summary?.totalEntries ?? 0;
  const detail =
    entries === 0
      ? t.browser_activity_none
      : t.browser_activity_summary(
          String(entries),
          formatBytes(summary?.totalBytes ?? 0),
        );

  const handleErase = useCallback(async () => {
    setErasing(true);
    try {
      await window.feynest?.browser?.clearObservations?.();
      notify("info", t.browser_activity_erased);
    } catch (error) {
      notify("warn", error instanceof Error ? error.message : String(error));
    } finally {
      setErasing(false);
      setConfirming(false);
      refresh();
    }
  }, [notify, refresh, t]);

  return (
    <>
      <SettingsRow
        label={t.browser_activity_label}
        description={t.browser_activity_desc}
        align="start"
      >
        <div className="flex items-center gap-3">
          <span className="text-[11px] text-[var(--text-metadata)] tabular-nums whitespace-nowrap">
            {detail}
          </span>
          <button
            type="button"
            disabled={entries === 0}
            className="text-[11px] text-[var(--text-metadata)] hover:text-[var(--status-err-ink)] disabled:opacity-40 disabled:hover:text-[var(--text-metadata)] transition-colors duration-quick"
            onClick={() => setConfirming(true)}
          >
            {t.browser_activity_erase}
          </button>
        </div>
      </SettingsRow>
      <ConfirmDialog
        open={confirming}
        title={t.browser_activity_confirm_title}
        body={t.browser_activity_confirm_body(
          String(entries),
          formatBytes(summary?.totalBytes ?? 0),
        )}
        confirmLabel={t.browser_activity_confirm}
        busyLabel={t.browser_activity_erasing}
        busy={erasing}
        confirmTone="danger"
        onCancel={() => setConfirming(false)}
        onConfirm={() => void handleErase()}
      />
    </>
  );
}

export function SettingsModal({ onClose }: Props) {
  useBodyScrollLock(true);
  const { locale, setLocale } = useLocaleStore();
  const {
    wallpaperLook,
    setWallpaperLook,
    canvasBackgroundImage,
    setCanvasBackgroundImage,
    terminalFontSize,
    setTerminalFontSize,
    terminalFontFamily,
    setTerminalFontFamily,
    terminalRenderer,
    setTerminalRenderer,
    composerEnabled,
    setComposerEnabled,
    browserEnabled,
    setBrowserEnabled,
    summaryEnabled,
    setSummaryEnabled,
    globalSearchEnabled,
    setGlobalSearchEnabled,
    petEnabled,
    setPetEnabled,
    completionGlowEnabled,
    setCompletionGlowEnabled,
    attentionPrefs,
    setAttentionPrefs,
    notchPrefs,
    setNotchPrefs,
    trackpadSwipeFocusEnabled,
    setTrackpadSwipeFocusEnabled,
    worktreeCompactColumns,
    setWorktreeCompactColumns,
    quitOnLastWindowClosed,
    setQuitOnLastWindowClosed,
    summaryCli,
    setSummaryCli,
    minimumContrastRatio,
    setMinimumContrastRatio,
    agentConfig,
    apiKeyConfigured,
    apiKeyMaskedHint,
    saveAgentApiKey,
    clearAgentApiKey,
    patchAgentConfig,
    setAgentConfig,
    newAgentMode,
    setNewAgentMode,
    agentAutoCompactAt,
    setAgentAutoCompactAt,
    agentSleep,
    setAgentSleep,
  } = usePreferencesStore();
  const [fontSizeDraft, setFontSizeDraft] = useState(terminalFontSize);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [savingApiKey, setSavingApiKey] = useState(false);
  const { shortcuts, setShortcut, resetAll } = useShortcutStore();
  const [downloadedFonts, setDownloadedFonts] = useState<Set<string>>(
    new Set(),
  );
  const [downloadingFont, setDownloadingFont] = useState<string | null>(null);
  const t = useT();
  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const initialTab = useSettingsModalStore((s) => s.initialTab);
  const [tab, setTab] = useState<Tab>(initialTab);
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutMap | null>(
    null,
  );
  const [conflicts, setConflicts] = useState<Set<keyof ShortcutMap>>(new Set());
  const backdropRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const previouslyFocused = useRef<HTMLElement | null>(null);
  const dismissLayerId = useDismissLayer({
    open: true, onDismiss: onClose, containerRef: shellRef,
    canDismiss: () => !recordingKey,
  });
  // Recording is a temporary layer: Escape cancels it before Settings can close.
  useDismissLayer({
    open: Boolean(recordingKey), onDismiss: () => setRecordingKey(null), containerRef: shellRef,
  });
  const [cliRegistered, setCliRegistered] = useState<boolean | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliPendingAction, setCliPendingAction] = useState<
    "register" | "unregister" | null
  >(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);

  const chatInputOverrides = useChatInputOverrideStore((s) => s.overrides);

  const tabs = useMemo<Tab[]>(() => {
    return [
      "general",
      "account",
      "appearance",
      "features",
      "phone",
      "host",
      "browser",
      "agent",
      "shortcuts",
    ];
  }, []);

  useEffect(() => {
    window.feynest?.cli.isRegistered().then(setCliRegistered);
  }, []);

  useEffect(() => {
    window.feynest?.updater
      .getVersion()
      .then(setAppVersion)
      .catch(() => {
        setAppVersion(null);
      });
  }, []);

  useEffect(() => {
    window.feynest?.fonts.listDownloaded().then((files) => {
      setDownloadedFonts(new Set(files));
    });
  }, []);

  // Focus management — remember what was focused when the modal opened
  // so we can restore it on close, and move focus into the shell so
  // keyboard users can immediately tab through the form.
  useEffect(() => {
    previouslyFocused.current = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => {
      const first = shellRef.current?.querySelector<HTMLElement>(
        '[data-rail-active="true"]',
      );
      if (shellRef.current) focusInitialDialogTarget(shellRef.current, first as HTMLButtonElement | null);
    });
    return () => {
      previouslyFocused.current?.focus?.();
    };
  }, []);

  const effectiveCliRegistered =
    cliPendingAction === "register"
      ? true
      : cliPendingAction === "unregister"
        ? false
        : cliRegistered;

  const cliBusyLabel =
    cliPendingAction === "register"
      ? t.cli_registering
      : cliPendingAction === "unregister"
        ? t.cli_unregistering
        : null;

  const cliStatusText = effectiveCliRegistered
    ? t.cli_registered
    : t.cli_not_registered;

  const handleCliIntegrationToggle = useCallback(
    async (nextEnabled: boolean) => {
      setCliLoading(true);
      setCliPendingAction(nextEnabled ? "register" : "unregister");

      try {
        if (nextEnabled) {
          const result = await window.feynest.cli.register();
          if (!result.ok) {
            useNotificationStore
              .getState()
              .notify("error", t.cli_register_failed);
            return;
          }
          if (!result.skillInstalled) {
            useNotificationStore
              .getState()
              .notify("warn", t.cli_register_skill_failed);
          }
          setCliRegistered(true);
        } else {
          const ok = await window.feynest.cli.unregister();
          if (!ok) {
            useNotificationStore
              .getState()
              .notify("error", t.cli_unregister_failed);
            return;
          }
          setCliRegistered(false);
        }
      } finally {
        setCliPendingAction(null);
        setCliLoading(false);
      }
    },
    [t],
  );

  // Keyboard handling. Three concerns share this listener so we can keep
  // capture-phase semantics consistent:
  //   1. Shortcut recording absorbs every keystroke when active.
  //   2. Esc closes when not recording.
  //   3. Tab/Shift+Tab cycles inside the shell (focus trap); when the
  //      focused element is a rail item, ↑/↓ flips between sections.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (recordingKey) {
        e.preventDefault();
        e.stopPropagation();
        const shortcut = eventToShortcut(e);
        if (!shortcut) return;
        const conflicting = Object.entries(shortcuts).find(
          ([k, v]) => k !== recordingKey && v === shortcut,
        );
        if (conflicting) {
          setConflicts(
            new Set([recordingKey, conflicting[0] as keyof ShortcutMap]),
          );
          setTimeout(() => setConflicts(new Set()), 2000);
          setRecordingKey(null);
          return;
        }
        setShortcut(recordingKey, shortcut);
        setConflicts(new Set());
        setRecordingKey(null);
        return;
      }
      const shell = shellRef.current;
      if (!shell) return;
      if (document.activeElement instanceof Node && shell.contains(document.activeElement)) {
        trapDialogTabKey(shell, e);
      } else if (!isTargetInsideLayerOrAbove(dismissLayerId, document.activeElement)) {
        trapDialogTabKey(shell, e);
      }
      const active = document.activeElement as HTMLElement | null;
      if (active?.dataset.railItem === "true") {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const idx = tabs.indexOf(tab);
          const nextIdx =
            e.key === "ArrowDown"
              ? (idx + 1) % tabs.length
              : (idx - 1 + tabs.length) % tabs.length;
          setTab(tabs[nextIdx]);
          requestAnimationFrame(() => {
            const next = shell.querySelector<HTMLElement>(
              `[data-rail-tab="${tabs[nextIdx]}"]`,
            );
            next?.focus();
          });
        }
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [recordingKey, shortcuts, setShortcut, onClose, tab, tabs, dismissLayerId]);

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === backdropRef.current && !recordingKey) onClose();
    },
    [onClose, recordingKey],
  );

  return createPortal(
    <div
      ref={backdropRef}
      className="tc-modal-backdrop tc-enter-fade"
      onClick={handleBackdropClick}
      role="dialog"
      aria-modal="true"
      aria-label={t.settings}
    >
      <div
        ref={shellRef}
        className="tc-modal-dialog tc-enter-fade-up flex h-[85vh] w-full max-w-3xl mx-4 flex-col overflow-hidden"
        style={{ minHeight: 540 }}
      >

        <div className="relative flex flex-1 min-h-0 overflow-hidden">
          {/* Rail — vertical category nav + persistent version footer.
              Sticky version row mirrors macOS System Settings: the
              user can always see what build they're on without paging
              into a tab for it. */}
          <nav
            aria-label="Settings sections"
            className="flex w-[200px] shrink-0 flex-col justify-between border-r border-[var(--divider)] bg-[var(--surface-inset)]"
          >
            <div className="flex flex-col gap-0.5 p-2">
              <h2 className="tc-panel-title px-3 pb-3 pt-2">{t.settings}</h2>
              {tabs.map((id) => {
                const active = tab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    data-rail-item="true"
                    data-rail-tab={id}
                    data-rail-active={active ? "true" : "false"}
                    className={`tc-settings-rail-item ${active ? "is-active" : ""}`}
                    onClick={() => setTab(id)}
                    aria-current={active ? "page" : undefined}
                  >
                    <span className="truncate text-left">
                      {
                        (t as unknown as Record<string, string>)[
                          TAB_LABEL_KEYS[id]
                        ]
                      }
                    </span>
                  </button>
                );
              })}
            </div>
            <UpdateStatusLine appVersion={appVersion} />
          </nav>

          {/* Pane — keyed on `tab` so the entrance animation re-triggers
              per switch. Quick opacity fade only — no slide; settings is
              not a place where motion should distract. */}
          <button
            type="button"
            className="absolute right-3 top-3 z-10 inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-quick"
            onClick={onClose}
            aria-label={t.close_settings}
            title={`${t.close_settings} (Esc)`}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3.5 3.5L10.5 10.5M10.5 3.5L3.5 10.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
          <div
            key={tab}
            className="tc-enter-fade-quick flex-1 overflow-y-auto px-8 py-6"
          >
            {tab === "general" && (
              <section>
                <SectionHeader title={t.settings_general} />
                <div className="flex flex-col gap-6">
                  <SettingsRow label={t.language}>
                    <ChoiceSegment
                      value={locale}
                      options={[
                        { value: "zh", label: "中文" },
                        { value: "en", label: "English" },
                      ]}
                      onChange={(v) => setLocale(v)}
                    />
                  </SettingsRow>

                  <DefaultEditorRow />

                  {cliRegistered !== null && (
                    <SettingsRow
                      label={
                        <span className="flex items-center gap-2">
                          {t.cli_label}
                          <span
                            className={`inline-flex h-1.5 w-1.5 rounded-full transition-opacity duration-quick motion-safe:animate-pulse ${
                              cliBusyLabel
                                ? "bg-[var(--accent)] opacity-100"
                                : "opacity-0"
                            }`}
                            aria-label={cliBusyLabel ?? undefined}
                            title={cliBusyLabel ?? undefined}
                          />
                        </span>
                      }
                      description={cliStatusText}
                    >
                      <OnOffSegment
                        value={!!effectiveCliRegistered}
                        onChange={(next) =>
                          void handleCliIntegrationToggle(next)
                        }
                        disabled={{
                          on: cliLoading || effectiveCliRegistered === true,
                          off: cliLoading || effectiveCliRegistered === false,
                        }}
                      />
                    </SettingsRow>
                  )}

                  {isMac && (
                    <SettingsRow
                      label={t.quit_on_last_window_closed_toggle}
                      description={t.quit_on_last_window_closed_toggle_desc}
                    >
                      <OnOffSegment
                        value={quitOnLastWindowClosed}
                        onChange={setQuitOnLastWindowClosed}
                      />
                    </SettingsRow>
                  )}
                </div>
              </section>
            )}

            {tab === "appearance" && (
              <section>
                <SectionHeader title={t.settings_appearance} />
                <div className="flex flex-col gap-6">
                  {/* Theme was a one-shot toggle in the title bar, which is
                      chrome spent on something you set once. As a row here the
                      control names the theme it selects instead of flipping
                      you to whichever one you are not on. */}
                  <SettingsRow
                    label={t.settings_theme}
                    description={t.settings_theme_desc}
                  >
                    <ChoiceSegment
                      value={theme}
                      onChange={setTheme}
                      options={[
                        { value: "light" as const, label: t.settings_theme_light },
                        { value: "dark" as const, label: t.settings_theme_dark },
                      ]}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label={t.canvas_background_image}
                    description={t.canvas_background_image_desc}
                    align="start"
                  >
                    <div className="flex items-center gap-2">
                      {canvasBackgroundImage && (
                        <img
                          src={canvasBackgroundImage}
                          alt=""
                          className="h-8 w-8 rounded-md object-cover border border-[var(--border)]"
                        />
                      )}
                      <button
                        type="button"
                        className="rounded-md px-2.5 py-1 text-[12px] bg-[var(--surface)] text-[var(--accent)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-quick"
                        onClick={async () => {
                          const url =
                            await window.feynest.canvas.pickBackgroundImage();
                          if (url) setCanvasBackgroundImage(url);
                        }}
                      >
                        {canvasBackgroundImage
                          ? t.canvas_background_image_change
                          : t.canvas_background_image_choose}
                      </button>
                      {canvasBackgroundImage && (
                        <button
                          type="button"
                          className="rounded-md px-2.5 py-1 text-[12px] bg-[var(--surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-quick"
                          onClick={() => setCanvasBackgroundImage(null)}
                        >
                          {t.canvas_background_image_clear}
                        </button>
                      )}
                    </div>
                  </SettingsRow>

                  {canvasBackgroundImage && (
                    <WallpaperControls
                      image={canvasBackgroundImage}
                      look={wallpaperLook}
                      onChange={setWallpaperLook}
                    />
                  )}

                  <SettingsRow label={t.terminal_font_size}>
                    <SliderControl
                      min={6}
                      max={24}
                      step={1}
                      value={fontSizeDraft}
                      onChange={(v) => {
                        setFontSizeDraft(v);
                        setTerminalFontSize(v);
                      }}
                      format={(v) => `${v}px`}
                    />
                  </SettingsRow>

                  <div className="flex flex-col gap-2">
                    <span className="tc-body-sm text-[var(--text-primary)]">
                      {t.terminal_font}
                    </span>
                    <div className="flex flex-col gap-0.5 max-h-[260px] overflow-y-auto rounded-md border border-[var(--border)] p-1">
                      {FONT_REGISTRY.map((font) => {
                        const isBuiltin = font.source === "builtin";
                        const isDownloaded = downloadedFonts.has(font.fileName);
                        const isAvailable = isBuiltin || isDownloaded;
                        const isSelected = terminalFontFamily === font.id;
                        const isDownloading = downloadingFont === font.id;
                        const fontBadgeClass =
                          "inline-flex min-w-[88px] justify-center text-[11px] px-1.5 py-0.5 rounded";

                        return (
                          <div
                            key={font.id}
                            className={`flex items-center justify-between px-3 py-2 rounded-md text-left transition-colors duration-quick ${
                              isSelected
                                ? "bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                : isAvailable
                                  ? "text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] cursor-pointer"
                                  : "text-[var(--text-muted)]"
                            }`}
                            onClick={() => {
                              if (isAvailable) setTerminalFontFamily(font.id);
                            }}
                          >
                            <div className="flex flex-col gap-0.5 min-w-0">
                              <span className="text-[13px]">{font.name}</span>
                              {isAvailable && (
                                <span
                                  className="text-[12px] text-[var(--text-muted)] truncate"
                                  style={{
                                    fontFamily: `${font.cssFamily}, monospace`,
                                  }}
                                >
                                  {"AaBbCc 0123 →→ {}"}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 ml-2 shrink-0">
                              {isBuiltin && (
                                <span
                                  className={`${fontBadgeClass} bg-[var(--surface)] text-[var(--text-muted)]`}
                                >
                                  {t.font_builtin}
                                </span>
                              )}
                              {!isBuiltin && isDownloaded && (
                                <span
                                  className={`${fontBadgeClass} bg-[var(--surface)] text-[var(--text-muted)]`}
                                >
                                  {t.font_downloaded}
                                </span>
                              )}
                              {!isBuiltin &&
                                !isDownloaded &&
                                !isDownloading && (
                                  <button
                                    type="button"
                                    className={`${fontBadgeClass} bg-[var(--surface)] text-[var(--accent)] hover:text-[var(--text-primary)] hover:bg-[var(--surface-hover)] transition-colors duration-quick`}
                                    onClick={async (e) => {
                                      e.stopPropagation();
                                      setDownloadingFont(font.id);
                                      try {
                                        const result =
                                          await window.feynest.fonts.download(
                                            font.fileName,
                                          );
                                        if (result.ok) {
                                          await loadFont(font);
                                          setDownloadedFonts(
                                            (prev) =>
                                              new Set([...prev, font.fileName]),
                                          );
                                        } else {
                                          useNotificationStore
                                            .getState()
                                            .notify(
                                              "error",
                                              `${t.font_download_failed}: ${result.error ?? font.name}`,
                                            );
                                        }
                                      } catch (err) {
                                        useNotificationStore
                                          .getState()
                                          .notify(
                                            "error",
                                            `${t.font_download_failed}: ${err instanceof Error ? err.message : font.name}`,
                                          );
                                      }
                                      setDownloadingFont(null);
                                    }}
                                  >
                                    {t.font_download}
                                  </button>
                                )}
                              {isDownloading && (
                                <span
                                  className={`${fontBadgeClass} bg-[var(--surface)] text-[var(--text-muted)] flex items-center gap-1`}
                                  aria-live="polite"
                                >
                                  <svg
                                    className="animate-spin h-3 w-3"
                                    viewBox="0 0 16 16"
                                    fill="none"
                                  >
                                    <circle
                                      cx="8"
                                      cy="8"
                                      r="6"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      opacity="0.3"
                                    />
                                    <path
                                      d="M14 8a6 6 0 0 0-6-6"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                    />
                                  </svg>
                                  {t.font_downloading}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <SettingsRow
                    label={t.terminal_renderer}
                    description={t.terminal_renderer_desc}
                    align="start"
                  >
                    <ChoiceSegment
                      value={terminalRenderer}
                      options={[
                        { value: "webgl", label: t.terminal_renderer_webgl },
                        { value: "dom", label: t.terminal_renderer_dom },
                      ]}
                      onChange={(v) => setTerminalRenderer(v)}
                    />
                  </SettingsRow>

                  <SettingsRow label={t.minimum_contrast}>
                    <SliderControl
                      min={1}
                      max={7}
                      step={0.1}
                      value={minimumContrastRatio}
                      onChange={setMinimumContrastRatio}
                      format={(v) => (v <= 1 ? t.setting_off : v.toFixed(1))}
                    />
                  </SettingsRow>


                </div>
              </section>
            )}

            {tab === "features" && (
              <section>
                <SectionHeader title={t.settings_features} />
                <div className="flex flex-col gap-8">
                  <div className="flex flex-col gap-5">
                    <Eyebrow>
                      {(t as unknown as Record<string, string>)
                        .settings_features_group_canvas ?? "Canvas surfaces"}
                    </Eyebrow>
                    <SettingsRow
                      label={t.composer_toggle}
                      description={t.composer_toggle_desc}
                    >
                      <OnOffSegment
                        value={composerEnabled}
                        onChange={setComposerEnabled}
                      />
                    </SettingsRow>
                    <SettingsRow
                      label={t.worktree_compact_columns}
                      description={t.worktree_compact_columns_desc}
                    >
                      <SliderControl
                        min={1}
                        max={6}
                        step={1}
                        value={worktreeCompactColumns}
                        onChange={setWorktreeCompactColumns}
                        format={(v) => t.worktree_compact_columns_value(v)}
                      />
                    </SettingsRow>
                  </div>

                  <div className="flex flex-col gap-5">
                    <Eyebrow>
                      {(t as unknown as Record<string, string>)
                        .settings_features_group_workflow ?? "Workflow"}
                    </Eyebrow>
                    <SettingsRow
                      label={t.summary_toggle}
                      description={t.summary_toggle_desc}
                    >
                      <OnOffSegment
                        value={summaryEnabled}
                        onChange={setSummaryEnabled}
                      />
                    </SettingsRow>

                    {summaryEnabled && (
                      <SettingsRow
                        label={t.summary_cli_label}
                        description={t.summary_cli_desc}
                      >
                        <ChoiceSegment
                          value={summaryCli}
                          options={[
                            { value: "claude", label: "Claude" },
                            { value: "codex", label: "Codex" },
                          ]}
                          onChange={(v) => setSummaryCli(v)}
                        />
                      </SettingsRow>
                    )}

                    <SettingsRow
                      label={t.global_search_toggle}
                      description={t.global_search_toggle_desc}
                    >
                      <OnOffSegment
                        value={globalSearchEnabled}
                        onChange={setGlobalSearchEnabled}
                      />
                    </SettingsRow>
                  </div>

                  <div className="flex flex-col gap-5">
                    <Eyebrow>
                      {(t as unknown as Record<string, string>)
                        .settings_features_group_ambient ?? "Ambient"}
                    </Eyebrow>
                    <SettingsRow
                      label={t.pet_toggle}
                      description={t.pet_toggle_desc}
                    >
                      <OnOffSegment
                        value={petEnabled}
                        onChange={setPetEnabled}
                      />
                    </SettingsRow>
                    <SettingsRow
                      label={t.completion_glow_toggle}
                      description={t.completion_glow_toggle_desc}
                    >
                      <OnOffSegment
                        value={completionGlowEnabled}
                        onChange={setCompletionGlowEnabled}
                      />
                    </SettingsRow>
                  </div>

                  <div className="flex flex-col gap-5">
                    <Eyebrow>{t["attention.settingsGroup"]}</Eyebrow>
                    <p className="-mt-2 text-xs text-[var(--text-secondary)]">{t["attention.settingsHint"]}</p>
                    <SettingsRow label={t["attention.waiting"]}>
                      <OnOffSegment
                        value={attentionPrefs.waiting}
                        onChange={(waiting) => setAttentionPrefs({ waiting })}
                      />
                    </SettingsRow>
                    <SettingsRow label={t["attention.finished"]}>
                      <OnOffSegment
                        value={attentionPrefs.finished}
                        onChange={(finished) => setAttentionPrefs({ finished })}
                      />
                    </SettingsRow>
                    {attentionPrefs.finished && (
                      <SettingsRow
                        label={t["attention.workersFinished"]}
                        description={t["attention.workersFinishedHint"]}
                      >
                        <OnOffSegment
                          value={attentionPrefs.workersFinished}
                          onChange={(workersFinished) => setAttentionPrefs({ workersFinished })}
                        />
                      </SettingsRow>
                    )}
                    <SettingsRow label={t["attention.failed"]}>
                      <OnOffSegment
                        value={attentionPrefs.failed}
                        onChange={(failed) => setAttentionPrefs({ failed })}
                      />
                    </SettingsRow>
                    <SettingsRow label={t["attention.needsYou"]}>
                      <OnOffSegment
                        value={attentionPrefs.needsYou}
                        onChange={(needsYou) => setAttentionPrefs({ needsYou })}
                      />
                    </SettingsRow>
                  </div>

                  {isMac && (
                    <div className="flex flex-col gap-5" data-settings-section="notch-island">
                      <Eyebrow>Notch Island</Eyebrow>
                      <p className="-mt-2 text-xs text-[var(--text-secondary)]">
                        Shows your agents at the top of the screen while you&apos;re in other apps. Shortcut: ⌃⌥Space.
                      </p>
                      <SettingsRow
                        label="Enable Notch Island"
                        description="Monitor agents, chat with Manager, approve tools, and answer questions from any app or Space."
                      >
                        <OnOffSegment
                          value={notchPrefs.enabled}
                          onChange={(enabled) => setNotchPrefs({ enabled })}
                        />
                      </SettingsRow>
                      {notchPrefs.enabled && (
                        <>
                          <SettingsRow
                            label="Show on"
                            description="Choose which display hosts the Notch Island in multi-monitor setups."
                          >
                            <ChoiceSegment
                              value={notchPrefs.displayMode}
                              options={[
                                { value: "auto", label: "Auto (notch)" },
                                { value: "primary", label: "Main" },
                                { value: "builtin", label: "Built-in" },
                                { value: "cursor", label: "Follow mouse" },
                              ]}
                              onChange={(displayMode) => setNotchPrefs({ displayMode })}
                            />
                          </SettingsRow>
                          <SettingsRow
                            label="When Feynest is active"
                            description="Auto-silent hides the island completely while you are working inside Feynest."
                          >
                            <ChoiceSegment
                              value={notchPrefs.presenceMode}
                              options={[
                                { value: "auto-silent", label: "Silent in Feynest" },
                                { value: "urgent-only", label: "Urgent only" },
                                { value: "always", label: "Always show" },
                              ]}
                              onChange={(presenceMode) => setNotchPrefs({ presenceMode })}
                            />
                          </SettingsRow>
                          {notchPrefs.presenceMode === "auto-silent" && (
                            <SettingsRow
                              label="When away & idle"
                              description="Keep the small bar at the top of the screen while you're away, or show it only while agents are working."
                            >
                              <ChoiceSegment
                                value={notchPrefs.idleBehavior}
                                options={[
                                  { value: "always-bar", label: "Always rest" },
                                  { value: "running-only", label: "Active only" },
                                ]}
                                onChange={(idleBehavior) => setNotchPrefs({ idleBehavior })}
                              />
                            </SettingsRow>
                          )}
                          <SettingsRow
                            label="Auto-peek urgent approvals"
                            description="Briefly unfold a non-focus-stealing action card when an agent needs permission while you are in another app."
                          >
                            <OnOffSegment
                              value={notchPrefs.urgentPeek}
                              onChange={(urgentPeek) => setNotchPrefs({ urgentPeek })}
                            />
                          </SettingsRow>
                          <SettingsRow
                            label="Preview Notch Island"
                            description="Open the drawer right now to check Manager chat, approvals, and usage."
                          >
                            <button
                              type="button"
                              className="px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--surface-hover)] hover:bg-[var(--border)] text-[var(--text-primary)] border border-[var(--border)] cursor-pointer transition-colors"
                              data-notch-preview-btn=""
                              onClick={() => void window.feynest?.notch?.preview()}
                            >
                              Toggle Preview
                            </button>
                          </SettingsRow>
                        </>
                      )}
                    </div>
                  )}

                  {isMac && (
                    <div className="flex flex-col gap-5">
                      <Eyebrow>
                        {(t as unknown as Record<string, string>)
                          .settings_features_group_input ?? "Input"}
                      </Eyebrow>
                      <SettingsRow
                        label={t.trackpad_swipe_focus_toggle}
                        description={t.trackpad_swipe_focus_toggle_desc}
                      >
                        <OnOffSegment
                          value={trackpadSwipeFocusEnabled}
                          onChange={setTrackpadSwipeFocusEnabled}
                        />
                      </SettingsRow>
                    </div>
                  )}
                </div>
              </section>
            )}

            {tab === "account" && (
              <section>
                <SectionHeader title={t.pro.title} subtitle={t.pro.subtitle} />
                <PlanAccountSettings />
              </section>
            )}

            {tab === "phone" && (
              <section>
                <SectionHeader
                  title={t.ph.title}
                  subtitle={t.ph.subtitle}
                />
                <PhoneSettings hideHeader />
              </section>
            )}

            {tab === "host" && (
              <section>
                <SectionHeader title={t.host.title} subtitle={t.host.subtitle} />
                <AlwaysOnHostSettings hideHeader />
              </section>
            )}

            {tab === "browser" && (
              <section>
                <SectionHeader
                  title={t.settings_browser}
                  subtitle={t.settings_browser_subtitle}
                />
                <div className="flex flex-col gap-6">
                  <SettingsRow
                    label={t.browser_toggle}
                    description={t.browser_toggle_desc}
                  >
                    <OnOffSegment
                      value={browserEnabled}
                      onChange={setBrowserEnabled}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label={t.browser_profiles_label}
                    description={t.browser_profiles_desc}
                    align="start"
                  >
                    <button
                      type="button"
                      className="text-[11px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] transition-colors duration-quick whitespace-nowrap"
                      onClick={() => {
                        // Settings closes first: the profile manager is a modal
                        // of its own, and two stacked dialogs leave the user
                        // guessing which Escape dismisses which.
                        onClose();
                        useIdentityManagerStore.getState().openManager();
                      }}
                    >
                      {t.browser_profiles_manage}
                    </button>
                  </SettingsRow>

                  <BrowserActivityRow />

                  <SettingsRow
                    label={t.browser_chat_boxes_label}
                    description={t.browser_chat_boxes_desc}
                    align="start"
                  >
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-[var(--text-metadata)] tabular-nums whitespace-nowrap">
                        {chatInputOverrides.length === 0
                          ? t.browser_chat_boxes_none
                          : t.browser_chat_boxes_count(
                              String(chatInputOverrides.length),
                            )}
                      </span>
                      <button
                        type="button"
                        disabled={chatInputOverrides.length === 0}
                        className="text-[11px] text-[var(--text-metadata)] hover:text-[var(--text-primary)] disabled:opacity-40 disabled:hover:text-[var(--text-metadata)] transition-colors duration-quick"
                        onClick={() => {
                          const store = useChatInputOverrideStore.getState();
                          for (const override of [...store.overrides]) {
                            store.forget(override.host);
                          }
                        }}
                      >
                        {t.browser_chat_boxes_forget}
                      </button>
                    </div>
                  </SettingsRow>

                  <BrowserLoginsSettings />
                </div>
              </section>
            )}

            {tab === "agent" && (
              <section>
                <SectionHeader title={t.settings_agent} />
                <div className="flex flex-col gap-8">
                  <div className="flex flex-col gap-5">
                    <SettingsRow label={t.settings_new_agent_mode} description={t.settings_new_agent_mode_desc}>
                      <ChoiceSegment
                        value={newAgentMode}
                        options={[
                          { value: "auto", label: t.settings_new_agent_auto },
                          { value: "chat", label: t.workdesk_view_chat },
                          { value: "terminal", label: t.workdesk_view_terminal },
                        ]}
                        onChange={(v) => setNewAgentMode(v)}
                      />
                    </SettingsRow>
                    <SettingsRow label={t.settings_auto_compact} description={t.settings_auto_compact_desc} stacked>
                      <Dropdown
                        label={t.settings_auto_compact}
                        value={agentAutoCompactAt === null ? "off" : String(agentAutoCompactAt)}
                        options={[
                          { value: "off", label: t.settings_auto_compact_off },
                          ...AUTO_COMPACT_CHOICES.map((n) => ({ value: String(n), label: `${n / 1000}k` })),
                        ]}
                        onChange={(v) => setAgentAutoCompactAt(v === "off" ? null : Number(v))}
                      />
                    </SettingsRow>
                    <SettingsRow label={t.settings_agent_sleep} description={t.settings_agent_sleep_desc} stacked>
                      <Dropdown
                        label={t.settings_agent_sleep}
                        value={agentSleep === null ? "off" : String(agentSleep)}
                        options={[
                          { value: "off", label: t.settings_agent_sleep_off },
                          ...AGENT_SLEEP_CHOICES.map((n) => ({ value: String(n), label: t.settings_agent_sleep_after(n) })),
                        ]}
                        onChange={(v) => setAgentSleep(v === "off" ? null : Number(v))}
                      />
                    </SettingsRow>
                  </div>
                  <AccountsSettings />
                  <HarnessProfilesSettings />
                  <CustomAgentsSettings />
                  <WorkerServiceSettings />

                  <div className="flex flex-col gap-5">
                    <Eyebrow>{t.settings_section_agent_api}</Eyebrow>
                    <SettingsRow label={t.agent_provider}>
                      <ProviderDropdown
                        value={agentConfig.id}
                        onChange={(presetId) => {
                          if (presetId === agentConfig.id) return;
                          const preset = getPreset(presetId);
                          if (preset) {
                            setAgentConfig({
                              id: preset.id,
                              name: preset.name,
                              type: preset.type,
                              baseURL: preset.baseURL,
                              apiKey: "",
                              model: preset.defaultModel,
                            });
                          }
                        }}
                      />
                    </SettingsRow>
                    {agentConfig.id === "custom" && (
                      <SettingsRow label={t.agent_format}>
                        <ChoiceSegment
                          value={agentConfig.type}
                          options={[
                            { value: "openai", label: "OpenAI" },
                            { value: "anthropic", label: "Anthropic" },
                          ]}
                          onChange={(v) => patchAgentConfig({ type: v })}
                        />
                      </SettingsRow>
                    )}
                    <SettingsRow label={t.agent_base_url}>
                      <TextInput
                        value={agentConfig.baseURL}
                        onChange={(v) => patchAgentConfig({ baseURL: v })}
                        placeholder="https://api.example.com/v1"
                      />
                    </SettingsRow>
                    <SettingsRow label={t.agent_api_key}>
                      <div className="flex items-center gap-2 w-full">
                        <div className="flex-1 min-w-0">
                          <TextInput
                            type="password"
                            value={apiKeyDraft}
                            onChange={setApiKeyDraft}
                            placeholder={
                              apiKeyConfigured
                                ? `Saved (${apiKeyMaskedHint ?? "••••"})`
                                : (getPreset(agentConfig.id)?.keyPlaceholder ?? "...")
                            }
                          />
                        </div>
                        {apiKeyDraft.trim().length > 0 && (
                          <Button
                            size="sm"
                            tone="primary"
                            busy={savingApiKey}
                            onClick={async () => {
                              setSavingApiKey(true);
                              try {
                                await saveAgentApiKey(apiKeyDraft.trim());
                                setApiKeyDraft("");
                              } finally {
                                setSavingApiKey(false);
                              }
                            }}
                          >
                            Save
                          </Button>
                        )}
                        {apiKeyConfigured && !apiKeyDraft.trim() && (
                          <Button
                            size="sm"
                            tone="quiet"
                            onClick={() => void clearAgentApiKey()}
                          >
                            Clear
                          </Button>
                        )}
                      </div>
                    </SettingsRow>
                    <SettingsRow label={t.agent_model}>
                      <TextInput
                        value={agentConfig.model}
                        onChange={(v) => patchAgentConfig({ model: v })}
                        placeholder={
                          getPreset(agentConfig.id)?.defaultModel ?? ""
                        }
                      />
                    </SettingsRow>
                  </div>

                  <div className="flex flex-col gap-3">
                    <Eyebrow>{t.settings_section_agent_cli}</Eyebrow>
                    <CliToolsList />
                  </div>
                </div>
              </section>
            )}

            {tab === "shortcuts" && (
              <section>
                <SectionHeader title={t.settings_shortcuts} />
                <div className="flex flex-col gap-8">
                  {SHORTCUT_GROUPS.map(({ eyebrowKey, items }) => (
                    <div key={eyebrowKey} className="flex flex-col gap-1">
                      <Eyebrow>
                        {(t as unknown as Record<string, string>)[eyebrowKey] ??
                          eyebrowKey}
                      </Eyebrow>
                      <div className="mt-1 overflow-hidden rounded-md border border-[var(--border)]">
                        {items.map(({ key, labelKey }, idx) => (
                          <div
                            key={key}
                            className={`flex items-center justify-between px-3 py-2 ${
                              idx > 0 ? "border-t border-[var(--border)]" : ""
                            }`}
                          >
                            <span className="text-[13px] text-[var(--text-primary)]">
                              {(t as unknown as Record<string, string>)[
                                labelKey
                              ] ?? labelKey}
                            </span>
                            <ShortcutChip
                              value={shortcuts[key]}
                              isRecording={recordingKey === key}
                              onClick={() =>
                                setRecordingKey(
                                  recordingKey === key ? null : key,
                                )
                              }
                              conflict={conflicts.has(key)}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors duration-quick"
                      onClick={() => {
                        resetAll();
                        setConflicts(new Set());
                      }}
                    >
                      {t.shortcuts_reset}
                    </button>
                  </div>
                </div>
              </section>
            )}

          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
