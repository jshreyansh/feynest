import { useCallback, useEffect, useState } from "react";
import { Flag, Keyboard, SlidersHorizontal } from "lucide-react";
import { orderEditors } from "../../../shared/editors";
import { useT } from "../../i18n/useT";
import { useEditorStore, watchEditors } from "../../stores/editorStore";
import { useLocaleStore } from "../../stores/localeStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { checkForUpdates, useUpdaterStore } from "../../stores/updaterStore";
import { Button, StatusChip } from "../ui/parts";
import { CliArt, DockArt, SearchArt, SwipeArt } from "./settingsArt";
import {
  FeynestTile,
  isMac,
  MarkTile,
  OnOffSwitch,
  OptionCards,
  SettingsDrillInRow,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  ToggleCard,
} from "./settingsShared";

/** Which version this is, whether a newer one is out, and where to say something is wrong. */
function AboutCard({ appVersion, onReportProblem }: { appVersion: string | null; onReportProblem: () => void }) {
  const t = useT();
  const { status, downloadPercent, errorMessage, checked } = useUpdaterStore();
  const [restarting, setRestarting] = useState(false);
  useEffect(() => {
    if (status !== "ready") setRestarting(false);
  }, [status]);

  const busy = status === "checking" || status === "downloading";
  const upToDate = status === "idle" && checked === "up-to-date";
  const line =
    status === "checking" ? t.update_checking_short
    : status === "downloading" ? t.update_modal_downloading(downloadPercent)
    : status === "ready" ? t.update_modal_title_ready
    : status === "error" ? errorMessage ?? t.update_error
    : upToDate ? t.update_modal_latest
    : checked === "failed" ? `${t.update_modal_check_failed} ${t.update_modal_check_failed_hint}`
    : checked === "misplaced" ? t.update_modal_misplaced_hint
    : t.sv.aboutIdle;

  return (
    <div className="st-card" data-settings-section="general-about">
      <div className="flex items-center gap-3.5 px-4 py-3.5">
        <FeynestTile />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className="text-[length:var(--text-lg)] font-semibold tracking-[-0.01em] text-[var(--text-primary)]">
              Feynest <span className="tabular-nums">{appVersion ?? ""}</span>
            </span>
            {upToDate && <StatusChip tone="ok">{t.sv.aboutUpToDate}</StatusChip>}
          </span>
          <span className="tc-meta text-pretty" aria-live="polite">{line}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            tone="quiet"
            leading={<Flag size={13} strokeWidth={1.75} aria-hidden="true" />}
            onClick={onReportProblem}
          >
            {t.sv.aboutReport}
          </Button>
          {status === "ready" ? (
            <Button
              size="sm"
              tone="primary"
              busy={restarting}
              onClick={() => {
                if (restarting) return;
                setRestarting(true);
                window.feynest.updater.install();
              }}
            >
              {t.update_restart_short}
            </Button>
          ) : (
            <Button size="sm" tone="neutral" disabled={busy} onClick={() => void checkForUpdates()}>
              {t.update_check}
            </Button>
          )}
        </div>
      </div>
      {status === "downloading" && (
        <div className="h-[3px] bg-[var(--surface-inset)]" aria-hidden="true">
          <div className="h-full bg-[var(--accent)]" style={{ width: `${Math.round(downloadPercent)}%` }} />
        </div>
      )}
    </div>
  );
}

/** Which editor "Open in" offers first (T20). Nothing to choose from, nothing shown. */
function DefaultEditorCards() {
  const t = useT();
  const editors = useEditorStore((s) => s.editors);
  const defaultEditor = usePreferencesStore((s) => s.defaultEditor);
  const setDefaultEditor = usePreferencesStore((s) => s.setDefaultEditor);
  useEffect(() => watchEditors(), []);
  const current = orderEditors(editors, defaultEditor)[0];
  if (!current) return null;
  return (
    <SettingsSection title={t["editor.defaultLabel"]} subtitle={t["editor.defaultHint"]}>
      <div data-setting-id="general-default-editor" className="rounded-[var(--radius-card)]">
        <OptionCards
          label={t["editor.defaultLabel"]}
          value={current.id}
          columns={3}
          options={editors.map((editor) => ({ value: editor.id, label: editor.name, tile: <MarkTile name={editor.name} /> }))}
          onChange={setDefaultEditor}
        />
      </div>
    </SettingsSection>
  );
}

export function GeneralPage({
  onOpenShortcuts,
  onOpenAdvanced,
  onReportProblem,
  appVersion,
  onClose,
}: {
  onOpenShortcuts: () => void;
  onOpenAdvanced: () => void;
  onReportProblem: () => void;
  appVersion: string | null;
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
  const [analyticsStatus, setAnalyticsStatus] = useState<{
    enabled: boolean;
    envDisabled: boolean;
    saveError?: string;
  } | null>(null);
  const [analyticsPending, setAnalyticsPending] = useState(false);
  const [shield, setShield] = useState<{ enabled: boolean; available: boolean } | null>(null);

  useEffect(() => {
    window.feynest?.cli.isRegistered().then(setCliRegistered);
    window.feynest?.analytics
      ?.getStatus()
      .then(setAnalyticsStatus)
      .catch(() => setAnalyticsStatus(null));
    window.feynest?.secretShield
      ?.status()
      .then(setShield)
      .catch(() => setShield(null));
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
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        <AboutCard appVersion={appVersion} onReportProblem={onReportProblem} />

        <SettingsSection title={t.language}>
          <div data-setting-id="general-language" className="rounded-[var(--radius-card)]">
            <OptionCards
              label={t.language}
              value={locale}
              columns={2}
              options={[
                { value: "en", label: "English", tile: <MarkTile name="A" /> },
                { value: "zh", label: "中文", tile: <MarkTile name="文" /> },
              ]}
              onChange={(v) => setLocale(v)}
            />
          </div>
        </SettingsSection>

        <DefaultEditorCards />

        <SettingsSection title={t.sv.behaviourGroup}>
          <div className="st-grid st-grid-2">
            {cliRegistered !== null && (
              <ToggleCard
                settingId="general-shell-cli"
                art={<CliArt on={!!effectiveCliRegistered} />}
                label={t.cli_label}
                description={<span aria-live="polite">{cliBusyLabel ?? cliStatusText}</span>}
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
              </ToggleCard>
            )}

            {isMac && (
              <ToggleCard
                settingId="general-quit-last-window"
                art={<DockArt quits={quitOnLastWindowClosed} />}
                label={t.quit_on_last_window_closed_toggle}
                description={t.quit_on_last_window_closed_toggle_desc}
              >
                <OnOffSwitch
                  value={quitOnLastWindowClosed}
                  label={t.quit_on_last_window_closed_toggle}
                  onChange={setQuitOnLastWindowClosed}
                />
              </ToggleCard>
            )}

            <ToggleCard
              settingId="general-global-search"
              art={<SearchArt on={globalSearchEnabled} />}
              label={t.global_search_toggle}
              description={t.global_search_toggle_desc}
            >
              <OnOffSwitch
                value={globalSearchEnabled}
                label={t.global_search_toggle}
                onChange={setGlobalSearchEnabled}
              />
            </ToggleCard>

            {isMac && (
              <ToggleCard
                settingId="general-trackpad-swipe"
                art={<SwipeArt on={trackpadSwipeFocusEnabled} />}
                label={t.trackpad_swipe_focus_toggle}
                description={t.trackpad_swipe_focus_toggle_desc}
              >
                <OnOffSwitch
                  value={trackpadSwipeFocusEnabled}
                  label={t.trackpad_swipe_focus_toggle}
                  onChange={setTrackpadSwipeFocusEnabled}
                />
              </ToggleCard>
            )}
          </div>
        </SettingsSection>

        {(analyticsStatus !== null || shield !== null) && (
          <SettingsSection title={t.privacy_section_title}>
            <SettingsGroup>
              {shield !== null && (
                <SettingsRow settingId="general-secret-shield" label={t.secret_ask.setting} description={shield.available ? t.secret_ask.setting_desc : t.secret_ask.setting_none}>
                  <OnOffSwitch
                    value={shield.enabled && shield.available}
                    label={t.secret_ask.setting}
                    disabled={!shield.available}
                    onChange={(next) => {
                      void window.feynest.secretShield
                        .setEnabled(next)
                        .then(setShield)
                        .catch((err: unknown) => useNotificationStore.getState().notify("error", err instanceof Error ? err.message : String(err)));
                    }}
                  />
                </SettingsRow>
              )}
              {analyticsStatus !== null && (
              <SettingsRow
                settingId="general-anonymous-analytics"
                label={t.anonymous_analytics_toggle}
                description={
                  analyticsStatus.envDisabled
                    ? t.anonymous_analytics_env_disabled
                    : analyticsStatus.saveError
                      ? `${t.anonymous_analytics_toggle_desc} (${analyticsStatus.saveError})`
                      : t.anonymous_analytics_toggle_desc
                }
              >
                <OnOffSwitch
                  value={analyticsStatus.enabled}
                  label={t.anonymous_analytics_toggle}
                  disabled={analyticsStatus.envDisabled || analyticsPending}
                  onChange={(next) => {
                    if (analyticsPending) return;
                    setAnalyticsPending(true);
                    void window.feynest?.analytics
                      ?.setEnabled(next)
                      .then((updated) => {
                        setAnalyticsStatus(updated);
                        if (updated.saveError) {
                          useNotificationStore
                            .getState()
                            .notify("error", updated.saveError);
                        }
                      })
                      .catch((err: unknown) => {
                        const msg = err instanceof Error ? err.message : String(err);
                        useNotificationStore.getState().notify("error", msg);
                      })
                      .finally(() => setAnalyticsPending(false));
                  }}
                />
              </SettingsRow>
              )}
            </SettingsGroup>
          </SettingsSection>
        )}

        <SettingsSection title={t.sv.moreGroup}>
          <SettingsGroup>
            <SettingsDrillInRow
              settingId="shortcuts-overview"
              leading={<MarkTile name="K"><Keyboard size={16} strokeWidth={1.75} /></MarkTile>}
              label={t.settings_shortcuts}
              description={t.settings_shortcuts_desc}
              onClick={onOpenShortcuts}
            />
            <SettingsDrillInRow
              settingId="advanced-overview"
              leading={<MarkTile name="A"><SlidersHorizontal size={16} strokeWidth={1.75} /></MarkTile>}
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
