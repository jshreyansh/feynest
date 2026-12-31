import { useCallback, useEffect, useState } from "react";
import type { BrowserObservationSummary } from "../../../shared/browser-observation";
import { useT } from "../../i18n/useT";
import { useChatInputOverrideStore } from "../../stores/chatInputOverrideStore";
import { useIdentityManagerStore } from "../../stores/identityManagerStore";
import { useNotificationStore } from "../../stores/notificationStore";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { BrowserLoginsSettings } from "../BrowserLoginsSettings";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Button } from "../ui/parts";
import {
  OnOffSwitch,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "./settingsShared";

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

function BrowserActivityRow() {
  const t = useT();
  const notify = useNotificationStore((s) => s.notify);
  const [summary, setSummary] = useState<BrowserObservationSummary | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [erasing, setErasing] = useState(false);

  const refresh = useCallback(() => {
    window.feynest?.browser
      ?.observationSummary?.()
      .then(setSummary)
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
        settingId="browser-activity"
        label={t.browser_activity_label}
        description={t.browser_activity_desc}
        align="start"
      >
        <div className="flex items-center gap-2.5">
          <span className="whitespace-nowrap text-[11px] text-[var(--text-metadata)] tabular-nums">
            {detail}
          </span>
          <Button
            size="sm"
            tone="quiet"
            disabled={entries === 0}
            className="hover:!text-[var(--status-err-ink)]"
            onClick={() => setConfirming(true)}
          >
            {t.browser_activity_erase}
          </Button>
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

export function BrowserPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const browserEnabled = usePreferencesStore((s) => s.browserEnabled);
  const setBrowserEnabled = usePreferencesStore((s) => s.setBrowserEnabled);
  const chatInputOverrides = useChatInputOverrideStore((s) => s.overrides);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_browser}
        subtitle={t.settings_browser_subtitle}
        onClose={onClose}
      />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <SettingsSection sectionId="browser-controls">
          <SettingsGroup>
            <SettingsRow
              settingId="browser-toggle"
              label={t.browser_toggle}
              description={t.browser_toggle_desc}
            >
              <OnOffSwitch
                value={browserEnabled}
                label={t.browser_toggle}
                onChange={setBrowserEnabled}
              />
            </SettingsRow>

            <SettingsRow
              settingId="browser-profiles"
              label={t.browser_profiles_label}
              description={t.browser_profiles_desc}
              align="start"
            >
              <Button
                size="sm"
                tone="neutral"
                onClick={() => {
                  // Settings closes first so two dialogs never stack.
                  onClose();
                  useIdentityManagerStore.getState().openManager();
                }}
              >
                {t.browser_profiles_manage}
              </Button>
            </SettingsRow>

            <BrowserActivityRow />

            <SettingsRow
              settingId="browser-chat-boxes"
              label={t.browser_chat_boxes_label}
              description={t.browser_chat_boxes_desc}
              align="start"
            >
              <div className="flex items-center gap-2.5">
                <span className="whitespace-nowrap text-[11px] text-[var(--text-metadata)] tabular-nums">
                  {chatInputOverrides.length === 0
                    ? t.browser_chat_boxes_none
                    : t.browser_chat_boxes_count(
                        String(chatInputOverrides.length),
                      )}
                </span>
                <Button
                  size="sm"
                  tone="quiet"
                  disabled={chatInputOverrides.length === 0}
                  onClick={() => {
                    const store = useChatInputOverrideStore.getState();
                    for (const override of [...store.overrides]) {
                      store.forget(override.host);
                    }
                  }}
                >
                  {t.browser_chat_boxes_forget}
                </Button>
              </div>
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>

        <BrowserLoginsSettings />
      </div>
    </div>
  );
}
