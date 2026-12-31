import { useT } from "../../i18n/useT";
import {
  formatShortcut,
  useShortcutStore,
  type ShortcutMap,
} from "../../stores/shortcutStore";
import { Button } from "../ui/parts";
import {
  isMac,
  SettingsGroup,
  SettingsPageHeader,
  SettingsSection,
} from "./settingsShared";

const SHORTCUT_GROUPS: ReadonlyArray<{
  eyebrowKey: string;
  items: ReadonlyArray<{
    key: keyof ShortcutMap;
    labelKey: string;
    descKey?: string;
    clearable?: boolean;
  }>;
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
      {
        key: "nextNeedsMe",
        labelKey: "shortcut_next_needs_me",
        descKey: "shortcut_next_needs_me_desc",
        clearable: true,
      },
    ],
  },
  {
    eyebrowKey: "settings_shortcut_group_terminal",
    items: [
      { key: "newTerminal", labelKey: "shortcut_new_terminal" },
      { key: "renameTerminalTitle", labelKey: "shortcut_rename_terminal_title" },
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
      { key: "toggleSessionsOverlay", labelKey: "shortcut_toggle_sessions_overlay" },
      { key: "toggleActivityHeatmap", labelKey: "shortcut_toggle_activity_heatmap" },
      { key: "commandPalette", labelKey: "shortcut_command_palette" },
      { key: "toggleSnapshotHistory", labelKey: "shortcut_toggle_snapshot_history" },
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

function ShortcutChip({
  value,
  isRecording,
  onClick,
  onClear,
  conflict,
}: {
  value: string;
  isRecording: boolean;
  onClick: () => void;
  onClear?: () => void;
  conflict: boolean;
}) {
  const t = useT();
  const formatted = formatShortcut(value, isMac);
  return (
    <div className="flex items-center gap-2">
      {conflict && (
        <span className="text-[length:var(--text-xs)] text-[var(--status-err-ink)]">
          {t.shortcuts_conflict}
        </span>
      )}
      {onClear && formatted && !isRecording && (
        <button
          type="button"
          className="text-[length:var(--text-xs)] text-[var(--text-muted)] transition-colors duration-quick hover:text-[var(--text-primary)]"
          onClick={onClear}
        >
          {t.shortcuts_clear}
        </button>
      )}
      <button
        type="button"
        className={`tc-kbd min-w-[120px] justify-center ${
          isRecording
            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
            : !formatted
              ? "text-[var(--text-muted)]"
              : ""
        }`}
        onClick={onClick}
      >
        {isRecording
          ? t.shortcuts_press_hint
          : formatted || t.shortcuts_set_key}
      </button>
    </div>
  );
}

export function ShortcutsPage({
  recordingKey,
  onRecordKey,
  conflicts,
  onClearConflicts,
  onBack,
  onClose,
}: {
  recordingKey: keyof ShortcutMap | null;
  onRecordKey: (key: keyof ShortcutMap | null) => void;
  conflicts: ReadonlySet<keyof ShortcutMap>;
  onClearConflicts: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const dict = t as unknown as Record<string, string>;
  const { shortcuts, setShortcut, resetAll } = useShortcutStore();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_shortcuts}
        backLabel={t.settings_general}
        onBack={onBack}
        onClose={onClose}
        actions={
          <Button
            size="sm"
            tone="quiet"
            onClick={() => {
              resetAll();
              onClearConflicts();
            }}
          >
            {t.shortcuts_reset}
          </Button>
        }
      />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {SHORTCUT_GROUPS.map(({ eyebrowKey, items }) => (
          <SettingsSection key={eyebrowKey} title={dict[eyebrowKey] ?? eyebrowKey}>
            <SettingsGroup>
              {items.map(({ key, labelKey, descKey, clearable }) => (
                <div
                  key={key}
                  data-setting-id={`shortcut-${key}`}
                  className="flex items-center justify-between gap-4 px-4 py-2.5"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="tc-body-sm text-[var(--text-primary)]">
                      {dict[labelKey] ?? labelKey}
                    </span>
                    {descKey && (
                      <span className="tc-meta">{dict[descKey] ?? descKey}</span>
                    )}
                  </div>
                  <ShortcutChip
                    value={shortcuts[key]}
                    isRecording={recordingKey === key}
                    onClick={() =>
                      onRecordKey(recordingKey === key ? null : key)
                    }
                    onClear={
                      clearable
                        ? () => {
                            setShortcut(key, "");
                            onClearConflicts();
                          }
                        : undefined
                    }
                    conflict={conflicts.has(key)}
                  />
                </div>
              ))}
            </SettingsGroup>
          </SettingsSection>
        ))}
      </div>
    </div>
  );
}
