import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { Button, Segmented } from "../ui/parts";
import {
  isMac,
  OnOffSwitch,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "./settingsShared";

export function NotificationsPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { attentionPrefs, setAttentionPrefs, notchPrefs, setNotchPrefs } =
    usePreferencesStore();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_notifications} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {/* All 5 Attention Switches */}
        <SettingsSection
          title={t.settings_alerts}
          subtitle={t["attention.settingsHint"]}
          sectionId="notifications-attention"
        >
          <SettingsGroup>
            <SettingsRow label={t["attention.waiting"]}>
              <OnOffSwitch
                value={attentionPrefs.waiting}
                label={t["attention.waiting"]}
                onChange={(waiting) => setAttentionPrefs({ waiting })}
              />
            </SettingsRow>

            <SettingsRow label={t["attention.needsYou"]}>
              <OnOffSwitch
                value={attentionPrefs.needsYou}
                label={t["attention.needsYou"]}
                onChange={(needsYou) => setAttentionPrefs({ needsYou })}
              />
            </SettingsRow>

            <SettingsRow label={t["attention.finished"]}>
              <OnOffSwitch
                value={attentionPrefs.finished}
                label={t["attention.finished"]}
                onChange={(finished) => setAttentionPrefs({ finished })}
              />
            </SettingsRow>

            {attentionPrefs.finished && (
              <SettingsRow
                label={t["attention.workersFinished"]}
                description={t["attention.workersFinishedHint"]}
                indent
              >
                <OnOffSwitch
                  value={attentionPrefs.workersFinished}
                  label={t["attention.workersFinished"]}
                  onChange={(workersFinished) =>
                    setAttentionPrefs({ workersFinished })
                  }
                />
              </SettingsRow>
            )}

            <SettingsRow label={t["attention.failed"]}>
              <OnOffSwitch
                value={attentionPrefs.failed}
                label={t["attention.failed"]}
                onChange={(failed) => setAttentionPrefs({ failed })}
              />
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>

        {/* Notch Island (macOS) with ALL 5 Sub-Controls */}
        {isMac && (
          <SettingsSection
            title={t.notch_settings.title}
            subtitle={t.notch_settings.subtitle}
            sectionId="notch-island"
          >
            <SettingsGroup>
              <SettingsRow
                label={t.notch_settings.enable}
                description={t.notch_settings.enableDesc}
              >
                <OnOffSwitch
                  value={notchPrefs.enabled}
                  label={t.notch_settings.enable}
                  onChange={(enabled) => setNotchPrefs({ enabled })}
                />
              </SettingsRow>

              {notchPrefs.enabled && (
                <>
                  <SettingsRow
                    label={t.notch_settings.showOn}
                    description={t.notch_settings.showOnDesc}
                  >
                    <Segmented
                      as="radio"
                      label={t.notch_settings.showOnAria}
                      value={notchPrefs.displayMode}
                      options={[
                        { value: "auto", label: t.notch_settings.auto },
                        { value: "primary", label: t.notch_settings.main },
                        { value: "builtin", label: t.notch_settings.builtin },
                        { value: "cursor", label: t.notch_settings.mouse },
                      ]}
                      onChange={(displayMode) => setNotchPrefs({ displayMode })}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label={t.notch_settings.active}
                    description={t.notch_settings.activeDesc}
                  >
                    <Segmented
                      as="radio"
                      label={t.notch_settings.activeAria}
                      value={notchPrefs.presenceMode}
                      options={[
                        { value: "auto-silent", label: t.notch_settings.silent },
                        { value: "urgent-only", label: t.notch_settings.urgent },
                        { value: "always", label: t.notch_settings.always },
                      ]}
                      onChange={(presenceMode) =>
                        setNotchPrefs({ presenceMode })
                      }
                    />
                  </SettingsRow>

                  {notchPrefs.presenceMode === "auto-silent" && (
                    <SettingsRow
                      label={t.notch_settings.idle}
                      description={t.notch_settings.idleDesc}
                      indent
                    >
                      <Segmented
                        as="radio"
                        label={t.notch_settings.idleAria}
                        value={notchPrefs.idleBehavior}
                        options={[
                          { value: "always-bar", label: t.notch_settings.rest },
                          { value: "running-only", label: t.notch_settings.running },
                        ]}
                        onChange={(idleBehavior) =>
                          setNotchPrefs({ idleBehavior })
                        }
                      />
                    </SettingsRow>
                  )}

                  <SettingsRow
                    label={t.notch_settings.peek}
                    description={t.notch_settings.peekDesc}
                  >
                    <OnOffSwitch
                      value={notchPrefs.urgentPeek}
                      label={t.notch_settings.peek}
                      onChange={(urgentPeek) => setNotchPrefs({ urgentPeek })}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label={t.notch_settings.preview}
                    description={t.notch_settings.previewDesc}
                  >
                    <Button
                      size="sm"
                      tone="neutral"
                      data-notch-preview-btn=""
                      onClick={() => void window.feynest?.notch?.preview()}
                    >
                      {t.notch_settings.toggle}
                    </Button>
                  </SettingsRow>
                </>
              )}
            </SettingsGroup>
          </SettingsSection>
        )}
      </div>
    </div>
  );
}
