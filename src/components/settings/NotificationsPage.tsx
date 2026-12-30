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
          title={t["attention.settingsGroup"]}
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
            title="Notch Island · ⌃⌥Space"
            subtitle="Shows your agents at the top of the screen while you're in other apps."
            sectionId="notch-island"
            action={
              notchPrefs.enabled ? (
                <Button
                  size="sm"
                  tone="quiet"
                  data-notch-preview-btn=""
                  onClick={() => void window.feynest?.notch?.preview()}
                >
                  Toggle preview
                </Button>
              ) : undefined
            }
          >
            <SettingsGroup>
              <SettingsRow
                label="Enable Notch Island"
                description="Monitor agents, chat with Manager, approve tools, and answer questions from any app or Space."
              >
                <OnOffSwitch
                  value={notchPrefs.enabled}
                  label="Enable Notch Island"
                  onChange={(enabled) => setNotchPrefs({ enabled })}
                />
              </SettingsRow>

              {notchPrefs.enabled && (
                <>
                  <SettingsRow
                    label="Show on"
                    description="Choose which display hosts the Notch Island in multi-monitor setups."
                  >
                    <Segmented
                      as="radio"
                      label="Show Notch Island on display"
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
                    <Segmented
                      as="radio"
                      label="Notch Island visibility when Feynest is active"
                      value={notchPrefs.presenceMode}
                      options={[
                        { value: "auto-silent", label: "Silent in Feynest" },
                        { value: "urgent-only", label: "Urgent only" },
                        { value: "always", label: "Always show" },
                      ]}
                      onChange={(presenceMode) =>
                        setNotchPrefs({ presenceMode })
                      }
                    />
                  </SettingsRow>

                  {notchPrefs.presenceMode === "auto-silent" && (
                    <SettingsRow
                      label="When away & idle"
                      description="Keep the small bar at the top of the screen while you're away, or show it only while agents are working."
                      indent
                    >
                      <Segmented
                        as="radio"
                        label="Notch Island behavior when away and idle"
                        value={notchPrefs.idleBehavior}
                        options={[
                          { value: "always-bar", label: "Always rest" },
                          { value: "running-only", label: "Active only" },
                        ]}
                        onChange={(idleBehavior) =>
                          setNotchPrefs({ idleBehavior })
                        }
                      />
                    </SettingsRow>
                  )}

                  <SettingsRow
                    label="Auto-peek urgent approvals"
                    description="Briefly unfold a non-focus-stealing action card when an agent needs permission while you are in another app."
                  >
                    <OnOffSwitch
                      value={notchPrefs.urgentPeek}
                      label="Auto-peek urgent approvals"
                      onChange={(urgentPeek) => setNotchPrefs({ urgentPeek })}
                    />
                  </SettingsRow>

                  <SettingsRow
                    label="Preview Notch Island"
                    description="Open the drawer right now to check Manager chat, approvals, and usage."
                  >
                    <Button
                      size="sm"
                      tone="neutral"
                      onClick={() => void window.feynest?.notch?.preview()}
                    >
                      Toggle preview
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
