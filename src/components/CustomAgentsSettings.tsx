import { useEffect, useMemo, useState } from "react";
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
import { useCustomAgentsStore } from "../stores/customAgentsStore";

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const selectCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const primaryBtnCls =
  "rounded-md bg-[var(--text-primary)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity duration-quick hover:opacity-90 disabled:opacity-40";

const ghostBtnCls =
  "rounded-md border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-quick hover:border-[var(--border-hover)] hover:text-[var(--text-primary)] disabled:opacity-40";

const dangerTextBtnCls =
  "text-[11.5px] text-[var(--text-metadata)] transition-colors duration-quick hover:text-[var(--danger,#e5484d)]";

function parseEnvText(text: string): { env?: Record<string, string>; error?: string } {
  const lines = text.split(/\r?\n/);
  const out: Record<string, string> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      return { error: `Line ${i + 1}: expected KEY=VALUE format.` };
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

function AgentAvatar({ name, iconUrl }: { name: string; iconUrl?: string }) {
  if (iconUrl) {
    return (
      <img
        src={iconUrl}
        alt=""
        width={20}
        height={20}
        className="h-5 w-5 shrink-0 rounded-[4px] bg-white/90 object-contain p-[2px]"
        draggable={false}
      />
    );
  }
  return (
    <span className="inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[4px] border border-[var(--border)] bg-[var(--surface)] text-[10px] font-semibold text-[var(--text-secondary)]">
      {(name.trim()[0] ?? "A").toUpperCase()}
    </span>
  );
}

export function CustomAgentsSettings() {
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
    const parsedEnv = parseEnvText(draft.envText);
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

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="tc-eyebrow">ACP Registry &amp; Custom CLIs</div>
          <p className="text-[12px] text-[var(--text-metadata)]">
            Install verified Agent Client Protocol (ACP) agents for Chat mode, or register any local
            CLI (Aider, Goose, Pi, OpenClaw, custom scripts) for Terminal tiles.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button type="button" className={ghostBtnCls} onClick={openRegistry}>
            {registryOpen ? "Hide Registry" : "Browse ACP Registry"}
          </button>
          <button
            type="button"
            className={ghostBtnCls}
            onClick={() => {
              setDraftError(null);
              setDraft(draftFromPreset("aider"));
            }}
          >
            + Add Custom CLI
          </button>
        </div>
      </div>

      {/* Installed ACP Registry & Custom CLI agents */}
      {agents.length > 0 ? (
        <div className="flex flex-col gap-2">
          {agents.map((agent) => {
            const protocolLabel =
              agent.protocol === "acp"
                ? agent.supportsTerminal
                  ? "ACP + Terminal"
                  : "ACP Chat"
                : "Terminal CLI";
            return (
              <div
                key={agent.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/35 px-3 py-2.5"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <AgentAvatar name={agent.name} iconUrl={agent.iconUrl} />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {agent.name}
                      </span>
                      <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-metadata)]">
                        {protocolLabel}
                      </span>
                      {agent.source === "acp-registry" && (
                        <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-metadata)]">
                          {agent.runnerKind ?? "registry"}
                          {agent.registryVersion ? ` · v${agent.registryVersion}` : ""}
                        </span>
                      )}
                      {!agent.enabled && (
                        <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-faint)]">
                          Disabled
                        </span>
                      )}
                    </div>
                    <span className="truncate font-mono text-[11px] text-[var(--text-metadata)]">
                      {[agent.command, ...agent.args].join(" ")}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <button
                    type="button"
                    className={ghostBtnCls}
                    onClick={() => void setEnabled(agent.id, !agent.enabled)}
                  >
                    {agent.enabled ? "Disable" : "Enable"}
                  </button>
                  {agent.source === "custom" && (
                    <button
                      type="button"
                      className={ghostBtnCls}
                      onClick={() => {
                        setDraftError(null);
                        setDraft(draftFromRecord(agent));
                      }}
                    >
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    className={dangerTextBtnCls}
                    onClick={() => void removeAgent(agent.id)}
                  >
                    {agent.source === "acp-registry" ? "Uninstall" : "Remove"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-3 text-[12px] text-[var(--text-metadata)]">
          No ACP Registry or custom CLI agents added yet. Browse the official ACP Registry or add a
          local CLI to launch it from any agent picker.
        </div>
      )}

      {/* Custom CLI / Custom ACP editor */}
      {draft && (
        <div className="flex flex-col gap-3 rounded-lg border border-[var(--border-hover)] bg-[var(--surface)]/50 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {draft.id ? "Edit Custom Agent" : "Add Custom CLI or ACP Agent"}
            </span>
            <button
              type="button"
              className="text-[11.5px] text-[var(--text-metadata)] hover:text-[var(--text-primary)]"
              onClick={() => setDraft(null)}
            >
              Cancel
            </button>
          </div>

          {!draft.id && (
            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Starter template</span>
                <select
                  className={selectCls}
                  value={draft.presetId}
                  onChange={(e) => setDraft(draftFromPreset(e.target.value))}
                >
                  {CUSTOM_AGENT_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Protocol</span>
                <select
                  className={selectCls}
                  value={draft.protocol}
                  onChange={(e) => {
                    const protocol = e.target.value as CustomAgentProtocol;
                    setDraft({
                      ...draft,
                      protocol,
                      supportsTerminal: protocol === "pty-only" ? true : draft.supportsTerminal,
                    });
                  }}
                >
                  <option value="pty-only">Terminal CLI (Native PTY tile)</option>
                  <option value="acp">ACP Server (Structured Chat over stdio)</option>
                </select>
              </label>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-metadata)]">Display name</span>
              <input
                type="text"
                className={inputCls}
                value={draft.name}
                placeholder="e.g. Aider, Goose, My Agent"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-metadata)]">
                {draft.protocol === "acp" ? "ACP executable" : "CLI command or path"}
              </span>
              <input
                type="text"
                className={`${inputCls} font-mono`}
                value={draft.command}
                placeholder={draft.protocol === "acp" ? "e.g. goose or /usr/local/bin/my-acp" : "e.g. aider"}
                onChange={(e) => setDraft({ ...draft, command: e.target.value })}
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--text-metadata)]">
              {draft.protocol === "acp" ? "ACP arguments (space-separated)" : "Launch arguments (optional)"}
            </span>
            <input
              type="text"
              className={`${inputCls} font-mono`}
              value={draft.argsText}
              placeholder={draft.protocol === "acp" ? "e.g. acp or --acp" : "e.g. --model sonnet"}
              onChange={(e) => setDraft({ ...draft, argsText: e.target.value })}
            />
          </label>

          {draft.protocol === "acp" && (
            <div className="flex flex-col gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)]/30 p-2.5">
              <label className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={draft.supportsTerminal}
                  onChange={(e) => setDraft({ ...draft, supportsTerminal: e.target.checked })}
                />
                Also allow switching to interactive Native Terminal mode
              </label>
              {draft.supportsTerminal && (
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-metadata)]">
                      Terminal command (defaults to executable)
                    </span>
                    <input
                      type="text"
                      className={`${inputCls} font-mono`}
                      value={draft.terminalCommand}
                      placeholder={draft.command || "same as ACP executable"}
                      onChange={(e) => setDraft({ ...draft, terminalCommand: e.target.value })}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-metadata)]">Terminal arguments</span>
                    <input
                      type="text"
                      className={`${inputCls} font-mono`}
                      value={draft.terminalArgsText}
                      placeholder="e.g. session"
                      onChange={(e) => setDraft({ ...draft, terminalArgsText: e.target.value })}
                    />
                  </label>
                </div>
              )}
            </div>
          )}

          {(draft.protocol === "pty-only" || draft.supportsTerminal) && (
            <div className="grid grid-cols-3 gap-2.5">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Prompt flag (optional)</span>
                <input
                  type="text"
                  className={`${inputCls} font-mono`}
                  value={draft.promptFlag}
                  placeholder="e.g. --message"
                  onChange={(e) => setDraft({ ...draft, promptFlag: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Resume flag (optional)</span>
                <input
                  type="text"
                  className={`${inputCls} font-mono`}
                  value={draft.resumeFlag}
                  placeholder="e.g. --resume"
                  onChange={(e) => setDraft({ ...draft, resumeFlag: e.target.value })}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Auto-approve flag</span>
                <input
                  type="text"
                  className={`${inputCls} font-mono`}
                  value={draft.autoApproveFlag}
                  placeholder="e.g. --yes"
                  onChange={(e) => setDraft({ ...draft, autoApproveFlag: e.target.value })}
                />
              </label>
            </div>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-[11px] text-[var(--text-metadata)]">
              Environment overrides (optional, one KEY=VALUE per line)
            </span>
            <textarea
              rows={2}
              className={`${inputCls} font-mono`}
              value={draft.envText}
              placeholder="OLLAMA_API_BASE=http://127.0.0.1:11434"
              onChange={(e) => setDraft({ ...draft, envText: e.target.value })}
            />
          </label>

          {draftError && (
            <p className="text-[11.5px] text-[var(--danger,#e5484d)]">{draftError}</p>
          )}

          <div className="flex items-center justify-end gap-2">
            <button type="button" className={ghostBtnCls} onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              type="button"
              className={primaryBtnCls}
              disabled={saving}
              onClick={() => void handleSaveCustom()}
            >
              {saving ? "Saving…" : draft.id ? "Update Agent" : "Add Agent"}
            </button>
          </div>
        </div>
      )}

      {/* Official ACP Registry Browser */}
      {registryOpen && (
        <div className="flex flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/30 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-col gap-0.5">
              <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
                Official ACP Registry
                {registry ? ` (${registry.agents.length} agents)` : ""}
              </span>
              <span className="text-[11px] text-[var(--text-metadata)]">
                Platform: {platformTarget ?? "unknown"} · npx: {runners.npx ? "ready" : "missing"} ·
                uvx: {runners.uvx ? "ready" : "missing"}
                {registry ? ` · ${registry.source}` : ""}
              </span>
            </div>
            <button
              type="button"
              className={ghostBtnCls}
              disabled={registryLoading}
              onClick={() => void fetchRegistry(true)}
            >
              {registryLoading ? "Refreshing…" : "Refresh"}
            </button>
          </div>

          <input
            type="text"
            className={inputCls}
            value={search}
            placeholder="Search ACP agents (e.g. Amp, Auggie, Copilot, Goose, Kimi, Pi…)"
            onChange={(e) => setSearch(e.target.value)}
          />

          {registryError && (
            <p className="text-[11.5px] text-[var(--danger,#e5484d)]">{registryError}</p>
          )}
          {installError && (
            <p className="text-[11.5px] text-[var(--danger,#e5484d)]">{installError}</p>
          )}

          {registryLoading && !registry ? (
            <div className="py-4 text-center text-[12px] text-[var(--text-metadata)]">
              Loading official ACP Registry…
            </div>
          ) : (
            <div className="flex max-h-[300px] flex-col gap-1.5 overflow-y-auto pr-1">
              {filteredRegistry.map((entry) => {
                const installed = installedByRegistryId.get(entry.id);
                const runner = selectAcpDistribution(entry, platformTarget, runners);
                const overlap = builtinOverlapForRegistryId(entry.id);
                const missingRunner =
                  (runner?.kind === "npx" && !runners.npx) ||
                  (runner?.kind === "uvx" && !runners.uvx);
                const needsUpdate =
                  installed && installed.registryVersion !== entry.version;
                const busy = installingId === entry.id;

                return (
                  <div
                    key={entry.id}
                    className="flex items-center justify-between gap-3 rounded-md border border-[var(--border)]/80 bg-[var(--surface)]/45 px-2.5 py-2"
                  >
                    <div className="flex min-w-0 items-start gap-2.5">
                      <div className="mt-0.5">
                        <AgentAvatar name={entry.name} iconUrl={entry.icon} />
                      </div>
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                            {entry.name}
                          </span>
                          <span className="text-[10.5px] text-[var(--text-faint)]">
                            v{entry.version}
                          </span>
                          {runner && (
                            <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-metadata)]">
                              {runner.kind}
                            </span>
                          )}
                          {overlap && (
                            <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-metadata)]">
                              Built-in {overlap} available
                            </span>
                          )}
                        </div>
                        {entry.description && (
                          <span className="line-clamp-2 text-[11px] text-[var(--text-metadata)]">
                            {entry.description}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="shrink-0">
                      {!runner ? (
                        <span className="text-[11px] text-[var(--text-faint)]">Unsupported OS</span>
                      ) : installed && !needsUpdate ? (
                        <span className="rounded-md border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--text-metadata)]">
                          Installed
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={ghostBtnCls}
                          disabled={busy || missingRunner}
                          title={
                            missingRunner
                              ? `Install ${runner.kind} on PATH first`
                              : `Install ${entry.name} via ${runner.kind}`
                          }
                          onClick={() => void handleInstall(entry)}
                        >
                          {busy
                            ? "Installing…"
                            : missingRunner
                              ? `Needs ${runner.kind}`
                              : needsUpdate
                                ? `Update v${entry.version}`
                                : "Install"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {filteredRegistry.length === 0 && (
                <div className="py-3 text-center text-[12px] text-[var(--text-metadata)]">
                  No ACP Registry agents match “{search}”.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
