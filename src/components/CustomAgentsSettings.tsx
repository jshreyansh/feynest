import { useEffect, useMemo, useState } from "react";
import { MessageSquare, PackagePlus, RefreshCw, SquareTerminal } from "lucide-react";
import {
  CUSTOM_AGENT_PRESETS,
  builtinOverlapForRegistryId,
  formatArgString,
  selectAcpDistribution,
  splitArgString,
  type AcpRegistryAgent,
  type CustomAgentProtocol,
  type CustomAgentRecord,
} from "../../shared/custom-agents";
import { useT } from "../i18n/useT";
import { useCustomAgentsStore } from "../stores/customAgentsStore";
import { RegistryIntro } from "./settings/AgentIntros";
import { Blank, Block, Item, List, MarkTile, Note, OptionCards } from "./settings/settingsKit";
import { Button, Checkbox, Dropdown, Field, SearchInput, StatusChip, Switch, TextArea, TextInput } from "./ui/parts";

function parseEnvText(text: string, badLine: (line: number) => string): { env?: Record<string, string>; error?: string } {
  const lines = text.split(/\r?\n/);
  const out: Record<string, string> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      return { error: badLine(i + 1) };
    }
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1);
    out[key] = val;
  }
  return { env: Object.keys(out).length > 0 ? out : undefined };
}

function formatEnvText(env: Record<string, string> | undefined): string {
  if (!env) return "";
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

interface CustomAgentDraft {
  id?: string;
  presetId: string;
  name: string;
  description: string;
  protocol: CustomAgentProtocol;
  command: string;
  argsText: string;
  supportsTerminal: boolean;
  terminalCommand: string;
  terminalArgsText: string;
  resumeFlag: string;
  promptFlag: string;
  autoApproveFlag: string;
  envText: string;
  enabled: boolean;
}

function draftFromPreset(presetId = "aider"): CustomAgentDraft {
  const preset =
    CUSTOM_AGENT_PRESETS.find((p) => p.id === presetId) ?? CUSTOM_AGENT_PRESETS[0];
  return {
    presetId: preset.id,
    name: preset.id.startsWith("custom-") ? "" : preset.label,
    description: preset.description,
    protocol: preset.protocol,
    command: preset.command,
    argsText: formatArgString(preset.args),
    supportsTerminal: preset.supportsTerminal ?? preset.protocol === "pty-only",
    terminalCommand: preset.terminalCommand ?? "",
    terminalArgsText: formatArgString(preset.terminalArgs ?? []),
    resumeFlag: preset.resumeFlag ?? "",
    promptFlag: preset.promptFlag ?? "",
    autoApproveFlag: preset.autoApproveFlag ?? "",
    envText: "",
    enabled: true,
  };
}

function draftFromRecord(record: CustomAgentRecord): CustomAgentDraft {
  return {
    id: record.id,
    presetId: record.protocol === "acp" ? "custom-acp" : "custom-cli",
    name: record.name,
    description: record.description ?? "",
    protocol: record.protocol,
    command: record.command,
    argsText: formatArgString(record.args),
    supportsTerminal: record.supportsTerminal ?? record.protocol === "pty-only",
    terminalCommand: record.terminalCommand ?? "",
    terminalArgsText: formatArgString(record.terminalArgs ?? []),
    resumeFlag: record.resumeFlag ?? "",
    promptFlag: record.promptFlag ?? "",
    autoApproveFlag: record.autoApproveFlag ?? "",
    envText: formatEnvText(record.env),
    enabled: record.enabled,
  };
}

/** Registry icons are drawn for a light page, so they sit on a white plate in both themes. */
function AgentAvatar({ name, iconUrl }: { name: string; iconUrl?: string }) {
  if (!iconUrl) return <MarkTile name={name || "A"} />;
  return <span className="st-tile st-tile-plate" aria-hidden="true"><img src={iconUrl} alt="" draggable={false} /></span>;
}

export function CustomAgentsSettings() {
  const w = useT().cx.customAgents;
  const agents = useCustomAgentsStore((s) => s.agents);
  const platformTarget = useCustomAgentsStore((s) => s.platformTarget);
  const runners = useCustomAgentsStore((s) => s.runners);
  const loaded = useCustomAgentsStore((s) => s.loaded);
  const registry = useCustomAgentsStore((s) => s.registry);
  const registryLoading = useCustomAgentsStore((s) => s.registryLoading);
  const registryError = useCustomAgentsStore((s) => s.registryError);
  const load = useCustomAgentsStore((s) => s.load);
  const saveAgent = useCustomAgentsStore((s) => s.saveAgent);
  const setEnabled = useCustomAgentsStore((s) => s.setEnabled);
  const removeAgent = useCustomAgentsStore((s) => s.removeAgent);
  const fetchRegistry = useCustomAgentsStore((s) => s.fetchRegistry);
  const installFromRegistry = useCustomAgentsStore((s) => s.installFromRegistry);

  const [draft, setDraft] = useState<CustomAgentDraft | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [registryOpen, setRegistryOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const installedByRegistryId = useMemo(() => {
    const map = new Map<string, CustomAgentRecord>();
    for (const a of agents) {
      if (a.registryId) map.set(a.registryId, a);
    }
    return map;
  }, [agents]);

  const filteredRegistry = useMemo(() => {
    const list = registry?.agents ?? [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.id.toLowerCase().includes(q) ||
        a.description.toLowerCase().includes(q) ||
        (a.authors ?? []).some((author) => author.toLowerCase().includes(q)),
    );
  }, [registry, search]);

  // With nothing added yet, the page shows what there is to add.
  const bare = loaded && agents.length === 0;
  useEffect(() => {
    if (bare && !registry && !registryLoading && !registryError) void fetchRegistry(false);
  }, [bare, registry, registryLoading, registryError, fetchRegistry]);
  const others = useMemo(() => (registry?.agents ?? []).filter((a) => !builtinOverlapForRegistryId(a.id)), [registry]);
  const introActions = (
    <span className="flex flex-none gap-2">
      <Button size="sm" tone="quiet" onClick={() => openEditor()}>{w.add}</Button>
      <Button size="sm" aria-expanded={false} onClick={() => openRegistry()}>{w.browse}</Button>
    </span>
  );

  const openRegistry = () => {
    const next = !registryOpen;
    setRegistryOpen(next);
    if (next && !registry && !registryLoading) {
      void fetchRegistry(false);
    }
  };

  const handleSaveCustom = async () => {
    if (!draft) return;
    setDraftError(null);
    const parsedEnv = parseEnvText(draft.envText, w.envError);
    if (parsedEnv.error) {
      setDraftError(parsedEnv.error);
      return;
    }
    setSaving(true);
    try {
      const result = await saveAgent({
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name,
        ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
        protocol: draft.protocol,
        command: draft.command,
        args: splitArgString(draft.argsText),
        ...(parsedEnv.env ? { env: parsedEnv.env } : {}),
        supportsTerminal: draft.protocol === "pty-only" ? true : draft.supportsTerminal,
        ...(draft.supportsTerminal && draft.terminalCommand.trim()
          ? { terminalCommand: draft.terminalCommand.trim() }
          : {}),
        ...(draft.supportsTerminal && draft.terminalArgsText.trim()
          ? { terminalArgs: splitArgString(draft.terminalArgsText) }
          : {}),
        ...(draft.resumeFlag.trim() ? { resumeFlag: draft.resumeFlag.trim() } : {}),
        ...(draft.promptFlag.trim() ? { promptFlag: draft.promptFlag.trim() } : {}),
        ...(draft.autoApproveFlag.trim() ? { autoApproveFlag: draft.autoApproveFlag.trim() } : {}),
        enabled: draft.enabled,
      });
      if (!result.ok) {
        setDraftError(result.error);
        return;
      }
      setDraft(null);
    } finally {
      setSaving(false);
    }
  };

  const handleInstall = async (entry: AcpRegistryAgent) => {
    setInstallError(null);
    setInstallingId(entry.id);
    try {
      const result = await installFromRegistry(entry.id);
      if (!result.ok) {
        setInstallError(`${entry.name}: ${result.error}`);
      }
    } finally {
      setInstallingId(null);
    }
  };

  const openEditor = () => {
    setDraftError(null);
    setDraft(draftFromPreset("aider"));
  };
  const patch = (next: Partial<CustomAgentDraft>) => setDraft((d) => (d ? { ...d, ...next } : d));
  const runnerNames = ["npx", "uvx"] as const;

  return (
    <div className="flex flex-col gap-6">
      <Block
        title={w.title}
        count={agents.length}
        hint={w.hint}
        action={
          (agents.length > 0 || draft || registryOpen) && (
            <>
              <Button size="sm" aria-expanded={registryOpen} onClick={openRegistry}>{registryOpen ? w.hide : w.browse}</Button>
              {!draft && <Button size="sm" onClick={openEditor}>{w.add}</Button>}
            </>
          )
        }
      >
        {agents.length > 0 ? (
          <List>
            {agents.map((agent) => {
              const registryAgent = agent.source === "acp-registry";
              const kind = agent.protocol !== "acp" ? w.kinds.terminal : agent.supportsTerminal ? w.kinds.both : w.kinds.chat;
              return (
                <Item
                  key={agent.id}
                  tile={<AgentAvatar name={agent.name} iconUrl={agent.iconUrl} />}
                  muted={!agent.enabled}
                  title={agent.name}
                  chips={<StatusChip>{kind}</StatusChip>}
                  meta={
                    <span className="line-clamp-1" title={[agent.command, ...agent.args].join(" ")}>
                      {registryAgent && `${[w.fromRegistry, agent.registryVersion && `v${agent.registryVersion}`, agent.runnerKind].filter(Boolean).join(" · ")} · `}
                      <span className="st-code !text-[var(--text-metadata)]">{[agent.command, ...agent.args].join(" ")}</span>
                    </span>
                  }
                  actions={
                    <>
                      {agent.source === "custom" && (
                        <Button
                          size="sm"
                          tone="quiet"
                          aria-label={w.editNamed(agent.name)}
                          onClick={() => {
                            setDraftError(null);
                            setDraft(draftFromRecord(agent));
                          }}
                        >
                          {w.edit}
                        </Button>
                      )}
                      <Button size="sm" tone="quiet" aria-label={w.removeNamed(agent.name)} onClick={() => void removeAgent(agent.id)}>
                        {registryAgent ? w.uninstall : w.remove}
                      </Button>
                      <Switch checked={agent.enabled} label={w.turnOn(agent.name)} onChange={(on) => void setEnabled(agent.id, on)} />
                    </>
                  }
                />
              );
            })}
          </List>
        ) : !draft && !registryOpen && (
          others.length > 0 ? (
            <RegistryIntro
              agents={others}
              action={introActions}
              onPick={(name) => {
                setSearch(name);
                setRegistryOpen(true);
              }}
            />
          ) : (
            <Blank icon={PackagePlus} title={w.none} action={introActions}>{w.noneHint}</Blank>
          )
        )}

        {draft && (
          <div className="st-list st-formcard">
            <div className="st-form">
              <span className="st-card-title">{draft.id ? w.editTitle : w.newTitle}</span>
              {!draft.id && (
                <>
                  <Field label={w.template}>
                    <Dropdown
                      size="md"
                      label="Starter template"
                      value={draft.presetId}
                      onChange={(next) => setDraft(draftFromPreset(next))}
                      options={CUSTOM_AGENT_PRESETS.map((preset) => ({ value: preset.id, label: preset.label }))}
                    />
                  </Field>
                  <OptionCards<CustomAgentProtocol>
                    columns={2}
                    label={w.protocol}
                    value={draft.protocol}
                    onChange={(protocol) => patch({ protocol, supportsTerminal: protocol === "pty-only" ? true : draft.supportsTerminal })}
                    options={[
                      { value: "pty-only", label: w.inTerminal, hint: w.inTerminalHint, tile: <MarkTile name=""><SquareTerminal size={15} strokeWidth={1.75} /></MarkTile> },
                      { value: "acp", label: w.inChat, hint: w.inChatHint, tile: <MarkTile name=""><MessageSquare size={15} strokeWidth={1.75} /></MarkTile> },
                    ]}
                  />
                </>
              )}
              <Field label={w.name} htmlFor="custom-agent-name">
                <TextInput id="custom-agent-name" value={draft.name} placeholder={w.namePlaceholder} onChange={(e) => patch({ name: e.target.value })} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={w.command} htmlFor="custom-agent-command">
                  <TextInput
                    id="custom-agent-command"
                    className="!font-mono"
                    value={draft.command}
                    placeholder={draft.protocol === "acp" ? "goose" : "aider"}
                    onChange={(e) => patch({ command: e.target.value })}
                  />
                </Field>
                <Field label={w.args} htmlFor="custom-agent-args">
                  <TextInput
                    id="custom-agent-args"
                    className="!font-mono"
                    value={draft.argsText}
                    placeholder={draft.protocol === "acp" ? "acp" : "--model sonnet"}
                    onChange={(e) => patch({ argsText: e.target.value })}
                  />
                </Field>
              </div>
              {draft.protocol === "acp" && (
                <>
                  <Checkbox checked={draft.supportsTerminal} onChange={(supportsTerminal) => patch({ supportsTerminal })} label={w.alsoTerminal} />
                  {draft.supportsTerminal && (
                    <div className="grid grid-cols-2 gap-3">
                      <Field label={w.terminalCommand} htmlFor="custom-agent-terminal-command">
                        <TextInput
                          id="custom-agent-terminal-command"
                          className="!font-mono"
                          value={draft.terminalCommand}
                          placeholder={draft.command || w.terminalCommandSame}
                          onChange={(e) => patch({ terminalCommand: e.target.value })}
                        />
                      </Field>
                      <Field label={w.terminalArgs} htmlFor="custom-agent-terminal-args">
                        <TextInput
                          id="custom-agent-terminal-args"
                          className="!font-mono"
                          value={draft.terminalArgsText}
                          placeholder="session"
                          onChange={(e) => patch({ terminalArgsText: e.target.value })}
                        />
                      </Field>
                    </div>
                  )}
                </>
              )}
              {(draft.protocol === "pty-only" || draft.supportsTerminal) && (
                <Field label={w.flags}>
                  <div className="grid grid-cols-3 gap-3">
                    {([
                      ["promptFlag", w.promptFlag, "--message"],
                      ["resumeFlag", w.resumeFlag, "--resume"],
                      ["autoApproveFlag", w.approveFlag, "--yes"],
                    ] as const).map(([key, label, example]) => (
                      <label key={key} className="flex min-w-0 flex-col gap-1">
                        <span className="tc-meta">{label}</span>
                        <TextInput className="!font-mono" value={draft[key]} placeholder={example} onChange={(e) => patch({ [key]: e.target.value })} />
                      </label>
                    ))}
                  </div>
                </Field>
              )}
              <Field label={w.env} htmlFor="custom-agent-env" hint={w.envHint}>
                <TextArea
                  id="custom-agent-env"
                  rows={2}
                  className="!font-mono"
                  value={draft.envText}
                  placeholder="OLLAMA_API_BASE=http://127.0.0.1:11434"
                  onChange={(e) => patch({ envText: e.target.value })}
                />
              </Field>
              {draftError && <Note tone="err" role="alert">{draftError}</Note>}
            </div>
            <div className="st-form-foot">
              <Button size="sm" tone="quiet" onClick={() => setDraft(null)}>{w.cancel}</Button>
              <Button size="sm" tone="primary" busy={saving} disabled={saving} onClick={() => void handleSaveCustom()}>
                {draft.id ? w.save : w.addAgent}
              </Button>
            </div>
          </div>
        )}
      </Block>

      {registryOpen && (
        <Block
          title={w.registry}
          count={registry?.agents.length}
          hint={w.registryHint}
          action={
            <>
              {runnerNames.map((name) =>
                // Quiet when all is well; only a missing one asks for attention.
                runners[name] ? (
                  <span key={name} className="tc-meta">{w.runner(name, true)}</span>
                ) : (
                  <StatusChip key={name} tone="warn" title={w.runnerMissing(name)}>{w.runner(name, false)}</StatusChip>
                ),
              )}
              <Button
                size="sm"
                busy={registryLoading}
                disabled={registryLoading}
                leading={<RefreshCw size={12} strokeWidth={1.75} />}
                title={[platformTarget && w.platform(platformTarget), registry?.source].filter(Boolean).join(" · ") || undefined}
                onClick={() => void fetchRegistry(true)}
              >
                {w.refresh}
              </Button>
            </>
          }
        >
          <SearchInput aria-label={w.search} placeholder={w.search} value={search} onChange={setSearch} />
          {registryError && <Note tone="err" role="alert">{registryError}</Note>}
          {installError && <Note tone="err" role="alert">{installError}</Note>}

          {registryLoading && !registry ? (
            <p role="status" className="tc-meta py-8 text-center">{w.loading}</p>
          ) : filteredRegistry.length === 0 ? (
            <p className="tc-meta py-8 text-center">{search.trim() ? w.noMatch(search.trim()) : w.empty}</p>
          ) : (
            <div className="st-store">
              {filteredRegistry.map((entry) => {
                const installed = installedByRegistryId.get(entry.id);
                const runner = selectAcpDistribution(entry, platformTarget, runners);
                const overlap = builtinOverlapForRegistryId(entry.id);
                const missingRunner = (runner?.kind === "npx" && !runners.npx) || (runner?.kind === "uvx" && !runners.uvx);
                const needsUpdate = installed && installed.registryVersion !== entry.version;
                const busy = installingId === entry.id;
                return (
                  <div key={entry.id} className="st-store-item">
                    <div className="flex items-center gap-3">
                      <AgentAvatar name={entry.name} iconUrl={entry.icon} />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="st-item-title whitespace-nowrap" title={entry.name}>{entry.name}</span>
                        <span className="st-item-meta truncate">{["v" + entry.version, runner?.kind, overlap && w.builtIn].filter(Boolean).join(" · ")}</span>
                      </div>
                      {!runner ? (
                        <span className="tc-meta">{w.unsupported}</span>
                      ) : installed && !needsUpdate ? (
                        <StatusChip tone="ok">{w.installed}</StatusChip>
                      ) : (
                        <Button
                          size="sm"
                          busy={busy}
                          disabled={busy || missingRunner}
                          title={missingRunner ? w.runnerMissing(runner.kind) : undefined}
                          aria-label={missingRunner ? undefined : needsUpdate ? `${w.update} ${entry.name} v${entry.version}` : w.installNamed(entry.name)}
                          onClick={() => void handleInstall(entry)}
                        >
                          {missingRunner ? w.needs(runner.kind) : needsUpdate ? w.update : w.install}
                        </Button>
                      )}
                    </div>
                    {entry.description && <span className="tc-meta line-clamp-2" title={entry.description}>{entry.description}</span>}
                  </div>
                );
              })}
            </div>
          )}
        </Block>
      )}
    </div>
  );
}
