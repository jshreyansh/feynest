import { useState } from "react";
import { useT } from "../../i18n/useT";
import {
  formatShortcut,
  useShortcutStore,
  type ShortcutMap,
} from "../../stores/shortcutStore";
import { Button, StatusChip } from "../ui/parts";
import {
  isMac,
  Keycaps,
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

type BoardKey = { k: string; cap?: string; w?: number };
const keys = (row: string): BoardKey[] => row.split("").map((k) => ({ k }));
const MOD: BoardKey = { k: "mod", cap: isMac ? "⌘" : "Ctrl", w: 1.6 };
const BOARD: readonly BoardKey[][] = [
  [...keys("`1234567890-="), { k: "backspace", cap: "⌫", w: 1.6 }],
  [{ k: "tab", cap: "⇥", w: 1.6 }, ...keys("qwertyuiop[]\\")],
  [{ k: "capslock", cap: "⇪", w: 1.9 }, ...keys("asdfghjkl;'"), { k: "enter", cap: "↩", w: 1.8 }],
  [{ k: "shift", cap: isMac ? "⇧" : "Shift", w: 2.4 }, ...keys("zxcvbnm,./"), { k: "shift", cap: isMac ? "⇧" : "Shift", w: 2.4 }],
  [{ k: "alt", cap: isMac ? "⌥" : "Alt", w: 1.6 }, MOD, { k: " ", cap: "", w: 7.4 }, MOD, { k: "alt", cap: isMac ? "⌥" : "Alt", w: 1.6 }],
];

/** The keys Feynest has taken, and the ones the shortcut you point at uses. */
function KeyboardMap({ used, lit, caption }: { used: ReadonlySet<string>; lit: string; caption: string }) {
  const t = useT();
  const on = new Set(lit ? lit.split("+") : []);
  return (
    <div className="st-stage" role="img" aria-label={t.sv.keyboardLabel}>
      <div className="st-board">
        {BOARD.map((row, r) => (
          <div key={r} className="st-board-row">
            {row.map((key, i) => (
              <span
                key={i}
                className="st-key"
                style={{ flex: `${key.w ?? 1} 1 0` }}
                data-used={used.has(key.k) ? "" : undefined}
                data-lit={on.has(key.k) ? "" : undefined}
              >
                {key.cap ?? key.k.toUpperCase()}
              </span>
            ))}
          </div>
        ))}
      </div>
      <p className="tc-meta border-t border-[var(--divider)] bg-[var(--surface-card)] px-4 py-2">{caption}</p>
    </div>
  );
}

function ShortcutChip({
  value,
  label,
  isRecording,
  onClick,
  onClear,
  conflict,
}: {
  value: string;
  label: string;
  isRecording: boolean;
  onClick: () => void;
  onClear?: () => void;
  conflict: boolean;
}) {
  const t = useT();
  const formatted = formatShortcut(value, isMac);
  return (
    <div className="flex shrink-0 items-center gap-2">
      {conflict && <StatusChip tone="err">{t.shortcuts_conflict}</StatusChip>}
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
        className="st-capbtn"
        data-recording={isRecording ? "" : undefined}
        data-conflict={conflict ? "" : undefined}
        aria-label={`${label}: ${isRecording ? t.shortcuts_press_hint : formatted || t.shortcuts_set_key}`}
        onClick={onClick}
      >
        {isRecording ? (
          <><span className="st-rec" aria-hidden="true" />{t.shortcuts_press_hint}</>
        ) : formatted ? (
          <Keycaps value={value} />
        ) : (
          t.shortcuts_set_key
        )}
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
  const [pointed, setPointed] = useState<keyof ShortcutMap | null>(null);
  const items = SHORTCUT_GROUPS.flatMap((g) => g.items);
  const used = new Set(items.flatMap(({ key }) => shortcuts[key].split("+")).filter(Boolean));
  const shown = recordingKey ?? pointed;
  const shownItem = items.find((i) => i.key === shown);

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
      <div className="px-6 pt-4" data-setting-id="shortcuts-overview">
        <KeyboardMap
          used={used}
          lit={recordingKey || !shown ? "" : shortcuts[shown]}
          caption={recordingKey ? t.sv.keyboardRecording : shownItem ? dict[shownItem.labelKey] ?? shownItem.labelKey : t.sv.keyboardHint}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {SHORTCUT_GROUPS.map(({ eyebrowKey, items }) => (
          <SettingsSection key={eyebrowKey} title={dict[eyebrowKey] ?? eyebrowKey}>
            <SettingsGroup>
              {items.map(({ key, labelKey, descKey, clearable }) => (
                <div
                  key={key}
                  data-setting-id={`shortcut-${key}`}
                  className="st-row flex items-center justify-between gap-4 py-1.5 pl-4 pr-2.5"
                  data-shown={pointed === key ? "" : undefined}
                  onPointerEnter={() => setPointed(key)}
                  onPointerLeave={() => setPointed(null)}
                  onFocus={() => setPointed(key)}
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
                    label={dict[labelKey] ?? labelKey}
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
