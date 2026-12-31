import { AUTO_COMPACT_CHOICES } from "../../../shared/auto-compact";
import { useT } from "../../i18n/useT";
import {
  AGENT_SLEEP_CHOICES,
  usePreferencesStore,
} from "../../stores/preferencesStore";
import { CustomAgentsSettings } from "../CustomAgentsSettings";
import { HarnessProfilesSettings } from "../HarnessProfilesSettings";
import { WorkerServiceSettings } from "../WorkerServiceSettings";
import { Dropdown, Segmented } from "../ui/parts";
import {
  OnOffSwitch,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
} from "./settingsShared";

export function AgentsPage({ onClose }: { onClose: () => void }) {
  const t = useT();
  const {
    newAgentMode,
    setNewAgentMode,
    agentAutoCompactAt,
    setAgentAutoCompactAt,
    agentSleep,
    setAgentSleep,
    summaryEnabled,
    setSummaryEnabled,
    summaryCli,
    setSummaryCli,
  } = usePreferencesStore();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader title={t.settings_agents} onClose={onClose} />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {/* Core Launch & Lifecycle */}
        <SettingsSection sectionId="agents-behaviour">
          <SettingsGroup>
            <SettingsRow
              settingId="agents-open-mode"
              label={t.settings_new_agent_mode}
              description={t.settings_new_agent_mode_desc}
            >
              <Segmented
                as="radio"
                label={t.settings_new_agent_mode}
                value={newAgentMode}
                options={[
                  { value: "auto", label: t.settings_new_agent_auto },
                  { value: "chat", label: t.workdesk_view_chat },
                  { value: "terminal", label: t.workdesk_view_terminal },
                ]}
                onChange={(v) => setNewAgentMode(v)}
              />
            </SettingsRow>

            <SettingsRow
              settingId="agents-auto-compact"
              label={t.settings_auto_compact}
              description={t.settings_auto_compact_desc}
            >
              <Dropdown
                size="md"
                label={t.settings_auto_compact}
                value={
                  agentAutoCompactAt === null ? "off" : String(agentAutoCompactAt)
                }
                options={[
                  { value: "off", label: t.settings_auto_compact_off },
                  ...AUTO_COMPACT_CHOICES.map((n) => ({
                    value: String(n),
                    label: `${n / 1000}k`,
                  })),
                ]}
                onChange={(v) =>
                  setAgentAutoCompactAt(v === "off" ? null : Number(v))
                }
              />
            </SettingsRow>

            <SettingsRow
              settingId="agents-sleep"
              label={t.settings_agent_sleep}
              description={t.settings_agent_sleep_desc}
            >
              <Dropdown
                size="md"
                label={t.settings_agent_sleep}
                value={agentSleep === null ? "off" : String(agentSleep)}
                options={[
                  { value: "off", label: t.settings_agent_sleep_off },
                  ...AGENT_SLEEP_CHOICES.map((n) => ({
                    value: String(n),
                    label: t.settings_agent_sleep_after(n),
                  })),
                ]}
                onChange={(v) => setAgentSleep(v === "off" ? null : Number(v))}
              />
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>

        {/* Terminal Summaries + Dependent Writer Row */}
        <SettingsSection
          title={t.settings_features_group_workflow}
          sectionId="agents-summaries"
        >
          <SettingsGroup>
            <SettingsRow
              label={t.summary_toggle}
              description={t.summary_toggle_desc}
            >
              <OnOffSwitch
                value={summaryEnabled}
                label={t.summary_toggle}
                onChange={setSummaryEnabled}
              />
            </SettingsRow>

            {summaryEnabled && (
              <SettingsRow
                label={t.summary_cli_label}
                description={t.summary_cli_desc}
                indent
              >
                <Segmented
                  as="radio"
                  label={t.summary_cli_label}
                  value={summaryCli}
                  options={[
                    { value: "claude", label: "Claude" },
                    { value: "codex", label: "Codex" },
                  ]}
                  onChange={(v) => setSummaryCli(v)}
                />
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>

        {/* Profiles, Custom / ACP Agents, and Persistent Worker Daemon */}
        <HarnessProfilesSettings />
        <CustomAgentsSettings />
        <WorkerServiceSettings />
      </div>
    </div>
  );
}
