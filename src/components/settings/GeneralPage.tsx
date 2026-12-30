import { useCallback, useEffect, useState } from "react";
import { orderEditors } from "../../../shared/editors";
import { useT } from "../../i18n/useT";
import { useEditorStore, watchEditors } from "../../stores/editorStore";
import { useLocaleStore } from "../../stores/localeStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { Dropdown, Segmented } from "../ui/parts";
import {
  isMac,
  OnOffSwitch,
  SettingsDrillInRow,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "./settingsShared";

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
    <SettingsRow
      settingId="general-default-editor"
      label={t["editor.defaultLabel"]}
      description={t["editor.defaultHint"]}
    >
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

export function GeneralPage({
  onOpenShortcuts,
  onOpenAdvanced,
  onClose,
}: {
  onOpenShortcuts: () => void;
  onOpenAdvanced: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { locale, setLocale } = useLocaleStore();
  const {
    quitOnLastWindowClosed,
    setQuitOnLastWindowClosed,
    globalSearchEnabled,
    setGlobalSearchEnabled,
    trackpadSwipeFocusEnabled,
    setTrackpadSwipeFocusEnabled,
  } = usePreferencesStore();

  const [cliRegistered, setCliRegistered] = useState<boolean | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliPendingAction, setCliPendingAction] = useState<
    "register" | "unregister" | null
  >(null);

  useEffect(() => {
    window.feynest?.cli.isRegistered().then(setCliRegistered);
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

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_general} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <SettingsSection>
          <SettingsGroup>
            <SettingsRow settingId="general-language" label={t.language}>
              <Segmented
                as="radio"
                label={t.language}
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
                settingId="general-shell-cli"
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
                <OnOffSwitch
                  value={!!effectiveCliRegistered}
                  label={t.cli_label}
                  onChange={(next) => void handleCliIntegrationToggle(next)}
                  disabled={{
                    on: cliLoading || effectiveCliRegistered === true,
                    off: cliLoading || effectiveCliRegistered === false,
                  }}
                />
              </SettingsRow>
            )}

            {isMac && (
              <SettingsRow
                settingId="general-quit-last-window"
                label={t.quit_on_last_window_closed_toggle}
                description={t.quit_on_last_window_closed_toggle_desc}
              >
                <OnOffSwitch
                  value={quitOnLastWindowClosed}
                  label={t.quit_on_last_window_closed_toggle}
                  onChange={setQuitOnLastWindowClosed}
                />
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>

        <SettingsSection title={t.settings_features_group_input}>
          <SettingsGroup>
            <SettingsRow
              settingId="general-global-search"
              label={t.global_search_toggle}
              description={t.global_search_toggle_desc}
            >
              <OnOffSwitch
                value={globalSearchEnabled}
                label={t.global_search_toggle}
                onChange={setGlobalSearchEnabled}
              />
            </SettingsRow>

            {isMac && (
              <SettingsRow
                settingId="general-trackpad-swipe"
                label={t.trackpad_swipe_focus_toggle}
                description={t.trackpad_swipe_focus_toggle_desc}
              >
                <OnOffSwitch
                  value={trackpadSwipeFocusEnabled}
                  label={t.trackpad_swipe_focus_toggle}
                  onChange={setTrackpadSwipeFocusEnabled}
                />
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>

        <SettingsSection>
          <SettingsGroup>
            <SettingsDrillInRow
              settingId="shortcuts-overview"
              label={t.settings_shortcuts}
              description={t.settings_shortcuts_desc}
              onClick={onOpenShortcuts}
            />
            <SettingsDrillInRow
              settingId="advanced-overview"
              label={t.settings_advanced}
              description={t.settings_advanced_desc}
              onClick={onOpenAdvanced}
            />
          </SettingsGroup>
        </SettingsSection>
      </div>
    </div>
  );
}
