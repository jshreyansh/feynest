import { useEffect, useState } from "react";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import type { TerminalType } from "../../types";
import { Button, Segmented } from "../ui/parts";
import {
  MONO_STYLE,
  OnOffSwitch,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SliderControl,
} from "./settingsShared";

const AGENT_TYPES = [
  "claude",
  "codex",
  "kimi",
  "antigravity",
  "opencode",
  "wuu",
] as const;

/** An agent's own name, not the command it runs as. */
const agentName = (type: string) => findAgentAdapter(type)?.displayName ?? type;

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
      window.feynest?.cli?.validateCommand(command).then((result) => {
        setStatuses((prev) => ({ ...prev, [agent]: result }));
      });
    }
  }, []);

  const handleValidate = (agent: TerminalType) => {
    const command =
      drafts[agent]?.trim() || cliCommands[agent]?.command || agent;
    setStatuses((prev) => ({ ...prev, [agent]: null }));
    window.feynest?.cli?.validateCommand(command).then((result) => {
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
    <SettingsGroup>
      {AGENT_TYPES.map((agent) => {
        const status = statuses[agent] ?? null;
        const saved = cliCommands[agent]?.command;
        const draft = drafts[agent] ?? saved ?? "";
        return (
          <div key={agent} className="flex items-center gap-3 px-4 py-2.5">
            <span
              className="tc-body-sm w-24 shrink-0 truncate"
            >
              {agentName(agent)}
            </span>

            <input
              type="text"
              className="flex-1 min-w-0 rounded-[var(--radius-ctrl)] border border-transparent bg-[var(--surface-inset)] h-7 px-2.5 text-[length:var(--text-sm)] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors duration-quick focus:border-[var(--control-border)] focus:outline-none"
              style={MONO_STYLE}
              placeholder={
                status?.ok
                  ? t.agent_command_placeholder(status.resolvedPath)
                  : agent
              }
              aria-label={agentName(agent)}
              value={draft}
              onChange={(e) =>
                setDrafts((prev) => ({ ...prev, [agent]: e.target.value }))
              }
              onBlur={() => handleSave(agent)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSave(agent);
              }}
            />

            <Button
              size="sm"
              tone="quiet"
              onClick={() => handleValidate(agent)}
            >
              {t.agent_validate}
            </Button>

            <span
              className={`flex min-w-[104px] shrink-0 items-center justify-end gap-1.5 text-[length:var(--text-xs)] tabular-nums ${
                status === null
                  ? "text-[var(--text-muted)]"
                  : status.ok
                    ? "text-[var(--text-secondary)]"
                    : "text-[var(--text-muted)]"
              }`}
            >
              <span
                className={`inline-flex h-1.5 w-1.5 shrink-0 rounded-full ${
                  status === null
                    ? "bg-[var(--text-faint)] animate-pulse"
                    : status.ok
                      ? "bg-[var(--status-ok)]"
                      : "bg-[var(--text-faint)]"
                }`}
              />
              {status === null
                ? t.agent_status_checking
                : status.ok
                  ? (status.version ? t.agent_status_found(status.version) : t.agent_status_found_plain)
                  : t.agent_status_not_found}
            </span>
          </div>
        );
      })}
    </SettingsGroup>
  );
}

export function AdvancedPage({
  onBack,
  onClose,
}: {
  onBack: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const {
    terminalRenderer,
    setTerminalRenderer,
    minimumContrastRatio,
    setMinimumContrastRatio,
    worktreeCompactColumns,
    setWorktreeCompactColumns,
    composerEnabled,
    setComposerEnabled,
    completionGlowEnabled,
    setCompletionGlowEnabled,
    petEnabled,
    setPetEnabled,
  } = usePreferencesStore();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_advanced}
        backLabel={t.settings_general}
        onBack={onBack}
        onClose={onClose}
      />
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <SettingsSection title={t.settings_features_group_canvas}>
          <SettingsGroup>
            <SettingsRow
              settingId="advanced-renderer"
              label={t.terminal_renderer}
              description={t.terminal_renderer_desc}
              align="start"
            >
              <Segmented
                as="radio"
                label={t.terminal_renderer}
                value={terminalRenderer}
                options={[
                  { value: "webgl", label: t.terminal_renderer_webgl },
                  { value: "dom", label: t.terminal_renderer_dom },
                ]}
                onChange={(v) => setTerminalRenderer(v)}
              />
            </SettingsRow>

            <SettingsRow
              settingId="advanced-contrast"
              label={t.minimum_contrast}
            >
              <SliderControl
                min={1}
                max={7}
                step={0.1}
                value={minimumContrastRatio}
                ariaLabel={t.minimum_contrast}
                onChange={setMinimumContrastRatio}
                format={(v) => (v <= 1 ? t.setting_off : v.toFixed(1))}
              />
            </SettingsRow>

            <SettingsRow
              settingId="advanced-compact-columns"
              label={t.worktree_compact_columns}
              description={t.worktree_compact_columns_desc}
            >
              <SliderControl
                min={1}
                max={6}
                step={1}
                value={worktreeCompactColumns}
                ariaLabel={t.worktree_compact_columns}
                onChange={setWorktreeCompactColumns}
                format={(v) => t.worktree_compact_columns_value(v)}
              />
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>

        <SettingsSection title={t.settings_features_group_ambient}>
          <SettingsGroup>
            <SettingsRow
              settingId="advanced-composer"
              label={t.composer_toggle}
              description={t.composer_toggle_desc}
            >
              <OnOffSwitch
                value={composerEnabled}
                label={t.composer_toggle}
                onChange={setComposerEnabled}
              />
            </SettingsRow>

            <SettingsRow
              settingId="advanced-completion-glow"
              label={t.completion_glow_toggle}
              description={t.completion_glow_toggle_desc}
            >
              <OnOffSwitch
                value={completionGlowEnabled}
                label={t.completion_glow_toggle}
                onChange={setCompletionGlowEnabled}
              />
            </SettingsRow>

            <SettingsRow
              settingId="advanced-pet"
              label={t.pet_toggle}
              description={t.pet_toggle_desc}
            >
              <OnOffSwitch
                value={petEnabled}
                label={t.pet_toggle}
                onChange={setPetEnabled}
              />
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>

        <SettingsSection
          title={t.settings_section_agent_cli}
          subtitle={t.agent_default_hint}
          sectionId="advanced-cli-tools"
        >
          <CliToolsList />
        </SettingsSection>
      </div>
    </div>
  );
}
