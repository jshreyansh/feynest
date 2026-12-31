import { useEffect, useState } from "react";
import { findAgentAdapter } from "../../../shared/agent-adapters";
import kimiMark from "../../assets/dock-icons/kimi.png";
import { useT } from "../../i18n/useT";
import { usePreferencesStore } from "../../stores/preferencesStore";
import { useThemeStore, XTERM_THEMES } from "../../stores/themeStore";
import { agentIcon } from "../../toolbar/agentIcons";
import type { TerminalType } from "../../types";
import { Button, StatusChip } from "../ui/parts";
import { ColumnsArt, ComposerArt, GlowArt, PetArt, RendererArt } from "./settingsArt";
import {
  Art,
  MarkTile,
  MONO_STYLE,
  OnOffSwitch,
  OptionCards,
  SettingsGroup,
  SettingsPageHeader,
  SettingsSection,
  SliderControl,
  ToggleCard,
} from "./settingsShared";

const AGENT_MARKS: Partial<Record<string, string>> = {
  claude: agentIcon("claude"),
  codex: agentIcon("codex"),
  kimi: kimiMark,
  antigravity: agentIcon("antigravity"),
  opencode: agentIcon("opencode"),
};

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
            <MarkTile src={AGENT_MARKS[agent]} name={agentName(agent)} />
            <span className="st-card-title w-[84px] shrink-0 truncate">{agentName(agent)}</span>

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

            <span className="flex min-w-[184px] shrink-0 justify-end">
              <StatusChip tone={status?.ok ? "ok" : "neutral"} title={status && !status.ok ? status.error : undefined}>
                {status === null
                  ? t.agent_status_checking
                  : status.ok
                    ? (status.version ? t.agent_status_found(status.version) : t.agent_status_found_plain)
                    : t.agent_status_not_found}
              </StatusChip>
            </span>
          </div>
        );
      })}
    </SettingsGroup>
  );
}

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Moves a colour away from the background in the terminal's own steps, until it reads clearly enough. */
function readable(color: string, background: string, ratio: number): string {
  const bg = channels(background);
  let fg = channels(color);
  const lighter = luminance(fg) >= luminance(bg);
  for (let i = 0; i < 60 && contrast(fg, bg) < ratio; i++) {
    fg = fg.map((v) => (lighter ? Math.min(255, v + Math.ceil((255 - v) * 0.1)) : Math.max(0, v - Math.ceil(v * 0.1))));
  }
  return `rgb(${fg.join(" ")})`;
}

/** The dimmest terminal text, as this setting leaves it. */
function ContrastSpecimen({ ratio }: { ratio: number }) {
  const t = useT();
  const c = XTERM_THEMES[useThemeStore((s) => s.theme)];
  const background = c.background ?? "";
  const ink = (color: string | undefined) => ({ color: color && background ? readable(color, background, ratio) : color });
  return (
    <div
      role="img"
      aria-label={t.sv.contrastLabel}
      className="flex h-[104px] shrink-0 flex-col justify-center gap-1 border-b border-[var(--divider)] px-4 text-[length:var(--text-sm)]"
      style={{ ...MONO_STYLE, background }}
    >
      <span style={ink(c.foreground)}>$ {t.sv.contrastNormal}</span>
      <span style={ink(c.brightBlack)}># {t.sv.contrastDim}</span>
      <span className="flex gap-3">
        <span style={ink(c.blue)}>src/</span><span style={ink(c.yellow)}>*.ts</span><span style={ink(c.green)}>+12</span><span style={ink(c.red)}>-3</span>
      </span>
    </div>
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
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-6 py-5">
        <SettingsSection title={t.terminal_renderer} subtitle={t.terminal_renderer_desc}>
          <div data-setting-id="advanced-renderer" className="rounded-[var(--radius-card)]">
            <OptionCards
              label={t.terminal_renderer}
              value={terminalRenderer}
              columns={2}
              options={[
                { value: "webgl", label: t.terminal_renderer_webgl, hint: t.sv.rendererFast, art: <RendererArt kind="webgl" /> },
                { value: "dom", label: t.terminal_renderer_dom, hint: t.sv.rendererSafe, art: <RendererArt kind="dom" /> },
              ]}
              onChange={(v) => setTerminalRenderer(v)}
            />
          </div>
        </SettingsSection>

        <SettingsSection title={t.settings_features_group_canvas}>
          <div className="st-grid st-grid-2">
            <div className="st-card" data-setting-id="advanced-contrast">
              <ContrastSpecimen ratio={minimumContrastRatio} />
              <div className="st-card-body">
                <span className="st-card-title">{t.minimum_contrast}</span>
                <SliderControl
                  fill
                  min={1}
                  max={7}
                  step={0.1}
                  value={minimumContrastRatio}
                  ariaLabel={t.minimum_contrast}
                  onChange={setMinimumContrastRatio}
                  format={(v) => (v <= 1 ? t.setting_off : v.toFixed(1))}
                />
              </div>
            </div>
            <div className="st-card" data-setting-id="advanced-compact-columns">
              <Art><ColumnsArt columns={worktreeCompactColumns} /></Art>
              <div className="st-card-body">
                <span className="st-card-title">{t.worktree_compact_columns}</span>
                <SliderControl
                  fill
                  min={1}
                  max={6}
                  step={1}
                  value={worktreeCompactColumns}
                  ariaLabel={t.worktree_compact_columns}
                  onChange={setWorktreeCompactColumns}
                  format={(v) => t.worktree_compact_columns_value(v)}
                />
                <span className="tc-meta text-pretty">{t.worktree_compact_columns_desc}</span>
              </div>
            </div>
          </div>
        </SettingsSection>

        <SettingsSection title={t.settings_features_group_ambient}>
          <div className="st-grid st-grid-3">
            <ToggleCard settingId="advanced-composer" art={<ComposerArt on={composerEnabled} />} label={t.composer_toggle} description={t.composer_toggle_desc}>
              <OnOffSwitch value={composerEnabled} label={t.composer_toggle} onChange={setComposerEnabled} />
            </ToggleCard>
            <ToggleCard settingId="advanced-completion-glow" art={<GlowArt on={completionGlowEnabled} />} label={t.completion_glow_toggle} description={t.completion_glow_toggle_desc}>
              <OnOffSwitch value={completionGlowEnabled} label={t.completion_glow_toggle} onChange={setCompletionGlowEnabled} />
            </ToggleCard>
            <ToggleCard settingId="advanced-pet" art={<PetArt on={petEnabled} />} label={t.pet_toggle} description={t.pet_toggle_desc}>
              <OnOffSwitch value={petEnabled} label={t.pet_toggle} onChange={setPetEnabled} />
            </ToggleCard>
          </div>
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
