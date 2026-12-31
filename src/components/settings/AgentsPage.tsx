import { AUTO_COMPACT_CHOICES } from "../../../shared/auto-compact";
import { useT } from "../../i18n/useT";
import {
  AGENT_SLEEP_CHOICES,
  usePreferencesStore,
} from "../../stores/preferencesStore";
import { agentIcon } from "../../toolbar/agentIcons";
import { CustomAgentsSettings } from "../CustomAgentsSettings";
import { HarnessProfilesSettings } from "../HarnessProfilesSettings";
import { WorkerServiceSettings } from "../WorkerServiceSettings";
import { Segmented } from "../ui/parts";
import { ContextGraph, ModeArt, SleepLine, SummaryArt } from "./settingsArt";
import {
  MarkTile,
  OnOffSwitch,
  OptionCards,
  SettingsPageHeader,
  SettingsSection,
} from "./settingsShared";

/** A value saved by another version that isn't one of today's choices still shows as chosen. */
function oddOne(value: number | null, choices: readonly number[], say: (n: number) => string) {
  return value === null || choices.includes(value) ? [] : [{ value: String(value), label: say(value) }];
}

/** Which agents a setting reaches, by their marks, and the fine print. */
function AppliesTo({ children }: { children: string }) {
  return (
    <div className="mt-3 flex items-start gap-3 border-t border-[var(--divider)] px-4 py-3">
      <span className="flex shrink-0 gap-1 pt-px">
        <img src={agentIcon("claude")} alt="Claude Code" title="Claude Code" className="h-[18px] w-[18px] object-contain" />
        <img src={agentIcon("codex")} alt="Codex" title="Codex" className="h-[18px] w-[18px] object-contain" />
      </span>
      <span className="tc-meta text-pretty">{children}</span>
    </div>
  );
}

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
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        <SettingsSection
          title={t.settings_new_agent_mode}
          subtitle={t.settings_new_agent_mode_desc}
          sectionId="agents-open-mode"
        >
          <OptionCards
            label={t.settings_new_agent_mode}
            value={newAgentMode}
            options={[
              { value: "auto", label: t.settings_new_agent_auto, hint: t.sv.modeAuto, art: <ModeArt mode="auto" /> },
              { value: "chat", label: t.workdesk_view_chat, hint: t.sv.modeChat, art: <ModeArt mode="chat" /> },
              { value: "terminal", label: t.workdesk_view_terminal, hint: t.sv.modeTerminal, art: <ModeArt mode="terminal" /> },
            ]}
            onChange={setNewAgentMode}
          />
        </SettingsSection>

        <SettingsSection sectionId="agents-behaviour">
          <div className="st-card" data-setting-id="agents-auto-compact">
            <div className="flex items-center justify-between gap-4 px-4 pt-3.5">
              <span className="st-card-title">{t.settings_auto_compact}</span>
              <Segmented
                as="radio"
                label={t.settings_auto_compact}
                value={agentAutoCompactAt === null ? "off" : String(agentAutoCompactAt)}
                options={[
                  { value: "off", label: t.settings_auto_compact_off },
                  ...AUTO_COMPACT_CHOICES.map((n) => ({ value: String(n), label: `${n / 1000}k` })),
                  ...oddOne(agentAutoCompactAt, AUTO_COMPACT_CHOICES, (n) => `${Math.round(n / 1000)}k`),
                ]}
                onChange={(v) => setAgentAutoCompactAt(v === "off" ? null : Number(v))}
              />
            </div>
            <div className="px-4 pt-3">
              <ContextGraph limit={agentAutoCompactAt} max={Math.max(...AUTO_COMPACT_CHOICES)} />
            </div>
            <AppliesTo>{t.settings_auto_compact_desc}</AppliesTo>
          </div>

          <div className="st-card" data-setting-id="agents-sleep">
            <div className="flex items-center justify-between gap-4 px-4 pt-3.5">
              <span className="st-card-title">{t.settings_agent_sleep}</span>
              <Segmented
                as="radio"
                label={t.settings_agent_sleep}
                value={agentSleep === null ? "off" : String(agentSleep)}
                options={[
                  { value: "off", label: t.settings_agent_sleep_off },
                  ...AGENT_SLEEP_CHOICES.map((n) => ({ value: String(n), label: t.sv.sleepMin(n) })),
                  ...oddOne(agentSleep, AGENT_SLEEP_CHOICES, t.sv.sleepMin),
                ]}
                onChange={(v) => setAgentSleep(v === "off" ? null : Number(v))}
              />
            </div>
            <div className="px-4 pt-4">
              <SleepLine minutes={agentSleep} />
            </div>
            <AppliesTo>{t.settings_agent_sleep_desc}</AppliesTo>
          </div>
        </SettingsSection>

        <SettingsSection
          title={t.settings_features_group_workflow}
          sectionId="agents-summaries"
        >
          <div className="st-card">
            <div className="flex">
              <div className="st-art w-[46%] !h-auto min-h-[104px] !border-b-0 border-r border-[var(--divider)]" aria-hidden="true">
                <SummaryArt on={summaryEnabled} icon={agentIcon("claude")} />
              </div>
              <div className="st-card-body flex-1 justify-center">
                <div className="st-card-head">
                  <span className="st-card-title">{t.summary_toggle}</span>
                  <OnOffSwitch value={summaryEnabled} label={t.summary_toggle} onChange={setSummaryEnabled} />
                </div>
                <span className="tc-meta text-pretty">{t.summary_toggle_desc}</span>
              </div>
            </div>
            {summaryEnabled && (
              <div className="flex flex-col gap-3 border-t border-[var(--divider)] p-4">
                <div className="flex flex-col gap-0.5">
                  <span className="st-card-title">{t.summary_cli_label}</span>
                  <span className="tc-meta">{t.summary_cli_desc}</span>
                </div>
                <OptionCards
                  label={t.summary_cli_label}
                  value={summaryCli}
                  columns={2}
                  options={[
                    { value: "claude", label: "Claude", tile: <MarkTile name="Claude" src={agentIcon("claude")} /> },
                    { value: "codex", label: "Codex", tile: <MarkTile name="Codex" src={agentIcon("codex")} /> },
                  ]}
                  onChange={setSummaryCli}
                />
              </div>
            )}
          </div>
        </SettingsSection>

        {/* Profiles, Custom / ACP Agents, and Persistent Worker Daemon */}
        <div className="st-embed" data-settings-section="agents-harness-profiles"><HarnessProfilesSettings /></div>
        <div className="st-embed" data-settings-section="agents-custom-acp"><CustomAgentsSettings /></div>
        <div className="st-embed" data-settings-section="agents-worker-daemon"><WorkerServiceSettings /></div>
      </div>
    </div>
  );
}
