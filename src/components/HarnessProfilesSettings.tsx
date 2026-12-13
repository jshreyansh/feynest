import { useEffect, useMemo, useState } from "react";
import { findAgentAdapter } from "../../shared/agent-adapters";
import {
  MODEL_CONNECTION_PRESETS,
  PROFILE_HARNESS_IDS,
  canonicalPresetId,
  connectionCompatibilitySummary,
  connectionCompatibleWithHarness,
  findConnectionPreset,
  harnessSupportsConnections,
  type HarnessProfile,
  type ModelConnectionAuthMode,
  type ModelConnectionKind,
  type ModelConnectionView,
  type OpenAiWireApi,
  type ProfileHarnessId,
} from "../../shared/harness-profiles";
import { isAccountHarnessId, isParallelAccountHarnessId } from "../../shared/accounts";
import { useAccountsStore } from "../stores/accountsStore";
import { useHarnessProfilesStore } from "../stores/harnessProfilesStore";
import { agentIcon } from "../toolbar/agentIcons";
import { ModelPickerCombobox } from "./ModelPickerCombobox";

const inputCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-faint)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const selectCls =
  "w-full rounded-md border border-[var(--border)] bg-[var(--surface)]/60 px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none transition-colors duration-quick hover:border-[var(--border-hover)] focus:border-[var(--accent)]";

const primaryBtnCls =
  "rounded-md bg-[var(--text-primary)] px-3 py-1.5 text-[12px] font-medium text-[var(--bg)] transition-opacity duration-quick hover:opacity-90 disabled:opacity-40";

const ghostBtnCls =
  "rounded-md border border-[var(--border)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-quick hover:border-[var(--border-hover)] hover:text-[var(--text-primary)]";

const dangerTextBtnCls =
  "text-[11.5px] text-[var(--text-metadata)] transition-colors duration-quick hover:text-[var(--danger,#e5484d)]";

function harnessDisplayName(id: ProfileHarnessId): string {
  return findAgentAdapter(id)?.displayName ?? id;
}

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

interface ConnectionDraft {
  id?: string;
  presetId: string;
  name: string;
  kind: ModelConnectionKind;
  authMode: ModelConnectionAuthMode;
  wireApi: OpenAiWireApi;
  baseURL: string;
  openaiBaseURL: string;
  defaultModel: string;
  apiKey: string;
  clearSecret: boolean;
  hasExistingSecret: boolean;
  secretHint?: string;
  showAdvanced: boolean;
}

function newConnectionDraft(presetId = "openrouter"): ConnectionDraft {
  const preset = findConnectionPreset(presetId) ?? MODEL_CONNECTION_PRESETS[0];
  return {
    presetId: preset.id,
    name: preset.name,
    kind: preset.kind,
    authMode: preset.authMode,
    wireApi: preset.wireApi ?? "responses",
    baseURL: preset.baseURL,
    openaiBaseURL: preset.openaiBaseURL ?? "",
    defaultModel: preset.defaultModel,
    apiKey: "",
    clearSecret: false,
    hasExistingSecret: false,
    showAdvanced: Boolean(preset.isCustom),
  };
}

function draftFromConnection(c: ModelConnectionView): ConnectionDraft {
  const canonical = canonicalPresetId(c.presetId);
  const preset = findConnectionPreset(canonical);
  const presetId =
    preset?.id ?? (c.kind === "anthropic" ? "custom-anthropic" : "custom-openai");
  const isCustomOrModified =
    !preset ||
    Boolean(preset.isCustom) ||
    preset.baseURL.replace(/\/+$/, "") !== c.baseURL.replace(/\/+$/, "");
  return {
    id: c.id,
    presetId,
    name: c.name,
    kind: c.kind,
    authMode: c.authMode,
    wireApi: c.wireApi ?? "responses",
    baseURL: c.baseURL,
    openaiBaseURL: c.openaiBaseURL ?? preset?.openaiBaseURL ?? "",
    defaultModel: c.defaultModel ?? "",
    apiKey: "",
    clearSecret: false,
    hasExistingSecret: c.hasSecret,
    secretHint: c.secretHint,
    showAdvanced: isCustomOrModified,
  };
}

interface ProfileDraft {
  id?: string;
  harnessId: ProfileHarnessId;
  label: string;
  connectionId: string;
  accountId: string;
  defaultModel: string;
  envText: string;
  enabled: boolean;
}

function newProfileDraft(): ProfileDraft {
  return {
    harnessId: "claude",
    label: "",
    connectionId: "",
    accountId: "",
    defaultModel: "",
    envText: "",
    enabled: true,
  };
}

function draftFromProfile(p: HarnessProfile): ProfileDraft {
  return {
    id: p.id,
    harnessId: p.harnessId,
    label: p.label,
    connectionId: p.connectionId ?? "",
    accountId: p.accountId ?? "",
    defaultModel: p.defaultModel ?? "",
    envText: formatEnvText(p.env),
    enabled: p.enabled,
  };
}

export function HarnessProfilesSettings() {
  const accounts = useAccountsStore((s) => s.accounts);
  const {
    connections,
    profiles,
    encryptionAvailable,
    loaded,
    load,
    saveConnection,
    deleteConnection,
    saveProfile,
    deleteProfile,
  } = useHarnessProfilesStore();

  const [connDraft, setConnDraft] = useState<ConnectionDraft | null>(null);
  const [connError, setConnError] = useState<string | null>(null);
  const [connSaving, setConnSaving] = useState(false);

  const [profDraft, setProfDraft] = useState<ProfileDraft | null>(null);
  const [profError, setProfError] = useState<string | null>(null);
  const [profSaving, setProfSaving] = useState(false);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  const connectionById = useMemo(
    () => new Map(connections.map((c) => [c.id, c])),
    [connections],
  );

  const compatibleConnections = useMemo(() => {
    if (!profDraft) return [];
    return connections.filter((c) =>
      connectionCompatibleWithHarness(c.kind, profDraft.harnessId),
    );
  }, [connections, profDraft]);

  const handleApplyPreset = (presetId: string) => {
    const preset = findConnectionPreset(presetId);
    if (!preset || !connDraft) return;
    setConnDraft({
      ...connDraft,
      presetId: preset.id,
      name: connDraft.id ? connDraft.name : preset.name,
      kind: preset.kind,
      authMode: preset.authMode,
      wireApi: preset.wireApi ?? "responses",
      baseURL: preset.baseURL,
      openaiBaseURL: preset.openaiBaseURL ?? "",
      defaultModel: connDraft.id ? connDraft.defaultModel : preset.defaultModel,
      showAdvanced: Boolean(preset.isCustom),
    });
  };

  const handleSaveConnection = async () => {
    if (!connDraft || connSaving) return;
    setConnError(null);
    setConnSaving(true);
    try {
      const apiKeyPayload = connDraft.clearSecret
        ? ""
        : connDraft.apiKey.trim()
          ? connDraft.apiKey.trim()
          : undefined;
      const result = await saveConnection({
        ...(connDraft.id ? { id: connDraft.id } : {}),
        presetId: connDraft.presetId,
        name: connDraft.name,
        kind: connDraft.kind,
        authMode: connDraft.authMode,
        ...(connDraft.kind === "openai" || connDraft.kind === "multi"
          ? { wireApi: connDraft.wireApi }
          : {}),
        baseURL: connDraft.baseURL,
        ...(connDraft.kind === "multi" && connDraft.openaiBaseURL.trim()
          ? { openaiBaseURL: connDraft.openaiBaseURL.trim() }
          : {}),
        defaultModel: connDraft.defaultModel || undefined,
        ...(apiKeyPayload !== undefined ? { apiKey: apiKeyPayload } : {}),
      });
      if (!result.ok) {
        setConnError(result.error);
      } else {
        setConnDraft(null);
      }
    } finally {
      setConnSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!profDraft || profSaving) return;
    setProfError(null);
    const parsedEnv = parseEnvText(profDraft.envText);
    if (parsedEnv.error) {
      setProfError(parsedEnv.error);
      return;
    }
    setProfSaving(true);
    try {
      const result = await saveProfile({
        ...(profDraft.id ? { id: profDraft.id } : {}),
        harnessId: profDraft.harnessId,
        label: profDraft.label,
        connectionId: profDraft.connectionId || null,
        accountId: profDraft.connectionId ? null : profDraft.accountId || null,
        defaultModel: profDraft.defaultModel || undefined,
        env: parsedEnv.env,
        enabled: profDraft.enabled,
      });
      if (!result.ok) {
        setProfError(result.error);
      } else {
        setProfDraft(null);
      }
    } finally {
      setProfSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      {/* 1. Model Connections */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-faint)]">
              Model Connections
            </h3>
            <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--text-metadata)]">
              Reusable endpoints (OpenRouter, Ollama, Anthropic, OpenAI, custom). API keys are encrypted in OS storage and stay in the main process.
            </p>
          </div>
          {!connDraft && (
            <button
              type="button"
              className={ghostBtnCls + " shrink-0"}
              onClick={() => {
                setConnError(null);
                setConnDraft(newConnectionDraft());
              }}
            >
              + Add connection
            </button>
          )}
        </div>

        {loaded && !encryptionAvailable && (
          <div className="rounded-md border border-[var(--amber,#d97706)]/40 bg-[var(--amber,#d97706)]/10 px-3 py-2 text-[11.5px] text-[var(--text-secondary)]">
            OS secure storage is unavailable in this environment. Keyless endpoints (such as local Ollama) work, but API keys cannot be stored.
          </div>
        )}

        {connections.length > 0 && (
          <div className="overflow-hidden rounded-md border border-[var(--border)]">
            {connections.map((conn, idx) => (
              <div
                key={conn.id}
                className={`flex items-center justify-between gap-3 px-3 py-2.5 ${
                  idx > 0 ? "border-t border-[var(--border)]" : ""
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                      {conn.name}
                    </span>
                    <span className="shrink-0 whitespace-nowrap rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] tracking-[0.02em] text-[var(--text-metadata)]">
                      {connectionCompatibilitySummary(conn.kind)}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-metadata)]">
                    {conn.hasSecret ? (
                      <span className="shrink-0 whitespace-nowrap text-[10.5px] text-[var(--green,#16a34a)]">
                        Key saved{conn.secretHint ? ` (${conn.secretHint})` : ""}
                      </span>
                    ) : (
                      <span className="shrink-0 whitespace-nowrap text-[10.5px] text-[var(--text-faint)]">
                        {conn.authMode === "none" ? "Local / keyless" : "No key"}
                      </span>
                    )}
                    <span className="truncate">
                      · {conn.baseURL}
                      {conn.defaultModel ? ` · ${conn.defaultModel}` : ""}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2.5">
                  <button
                    type="button"
                    className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    onClick={() => {
                      setConnError(null);
                      setConnDraft(draftFromConnection(conn));
                    }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={dangerTextBtnCls}
                    onClick={() => void deleteConnection(conn.id)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {connections.length === 0 && !connDraft && (
          <div className="rounded-md border border-dashed border-[var(--border)] px-3 py-3 text-[12px] text-[var(--text-metadata)]">
            No custom model connections yet. Add OpenRouter, local Ollama, or an API endpoint to pair with your harnesses.
          </div>
        )}

        {connDraft && (() => {
          const activePreset = findConnectionPreset(connDraft.presetId);
          const showApiKeyField = connDraft.authMode !== "none" || connDraft.hasExistingSecret;
          return (
          <div className="flex flex-col gap-3 rounded-md border border-[var(--border-hover)] bg-[var(--surface)]/30 p-3">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[var(--text-primary)]">
                {connDraft.id ? "Edit connection" : "New connection"}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Provider</span>
                <select
                  aria-label="Connection preset"
                  className={selectCls}
                  value={connDraft.presetId}
                  onChange={(e) => handleApplyPreset(e.target.value)}
                >
                  {MODEL_CONNECTION_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Name</span>
                <input
                  type="text"
                  aria-label="Connection name"
                  className={inputCls}
                  value={connDraft.name}
                  placeholder="e.g. OpenRouter"
                  onChange={(e) => setConnDraft({ ...connDraft, name: e.target.value })}
                />
              </label>
            </div>

            <p className="text-[11px] text-[var(--text-metadata)]">
              {activePreset?.hint ?? `Compatible with ${connectionCompatibilitySummary(connDraft.kind)}`}
            </p>

            <div className={`grid gap-3 ${showApiKeyField ? "grid-cols-2" : "grid-cols-1"}`}>
              {showApiKeyField && (
                <label className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[var(--text-metadata)]">
                      API Key {connDraft.authMode === "none" ? "(optional)" : ""}
                    </span>
                    {connDraft.hasExistingSecret && !connDraft.clearSecret && (
                      <button
                        type="button"
                        className="text-[10.5px] text-[var(--text-metadata)] underline hover:text-[var(--text-primary)]"
                        onClick={() =>
                          setConnDraft({ ...connDraft, clearSecret: true, apiKey: "" })
                        }
                      >
                        Clear saved key
                      </button>
                    )}
                  </div>
                  <input
                    type="password"
                    aria-label="API key"
                    className={inputCls}
                    value={connDraft.apiKey}
                    disabled={connDraft.clearSecret}
                    placeholder={
                      connDraft.clearSecret
                        ? "Saved key will be cleared"
                        : connDraft.hasExistingSecret
                          ? `Keep saved (${connDraft.secretHint ?? "••••"})`
                          : (activePreset?.keyPlaceholder ?? "...")
                    }
                    onChange={(e) =>
                      setConnDraft({ ...connDraft, apiKey: e.target.value, clearSecret: false })
                    }
                  />
                </label>
              )}

              <div className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Default Model (optional)</span>
                <ModelPickerCombobox
                  ariaLabel="Default model"
                  value={connDraft.defaultModel}
                  placeholder={activePreset?.modelPlaceholder ?? activePreset?.defaultModel ?? ""}
                  onChange={(nextModel) => setConnDraft({ ...connDraft, defaultModel: nextModel })}
                  endpointKey={`${connDraft.id ?? "new"}|${connDraft.presetId}|${connDraft.kind}|${connDraft.baseURL.trim()}|${connDraft.openaiBaseURL.trim()}`}
                  discoveryRequest={
                    connDraft.baseURL.trim()
                      ? (() => {
                          const existingConn = connDraft.id ? connectionById.get(connDraft.id) : undefined;
                          const unchangedSaved =
                            existingConn &&
                            !connDraft.apiKey.trim() &&
                            !connDraft.clearSecret &&
                            existingConn.baseURL === connDraft.baseURL.trim() &&
                            (existingConn.openaiBaseURL ?? "") === connDraft.openaiBaseURL.trim() &&
                            existingConn.kind === connDraft.kind &&
                            existingConn.authMode === connDraft.authMode &&
                            (existingConn.presetId ?? "") === connDraft.presetId;
                          if (unchangedSaved) {
                            return { connectionId: existingConn.id };
                          }
                          return {
                            ...(connDraft.id && !connDraft.clearSecret ? { connectionId: connDraft.id } : {}),
                            presetId: connDraft.presetId,
                            kind: connDraft.kind,
                            authMode: connDraft.authMode,
                            baseURL: connDraft.baseURL.trim(),
                            ...(connDraft.kind === "multi" && connDraft.openaiBaseURL.trim()
                              ? { openaiBaseURL: connDraft.openaiBaseURL.trim() }
                              : {}),
                            ...(connDraft.apiKey.trim() ? { apiKey: connDraft.apiKey.trim() } : {}),
                          };
                        })()
                      : null
                  }
                />
              </div>
            </div>

            <div>
              <button
                type="button"
                aria-expanded={connDraft.showAdvanced}
                className="flex items-center gap-1.5 text-[11px] text-[var(--text-metadata)] transition-colors duration-quick hover:text-[var(--text-primary)]"
                onClick={() =>
                  setConnDraft({ ...connDraft, showAdvanced: !connDraft.showAdvanced })
                }
              >
                <span className="inline-block w-3 text-center">
                  {connDraft.showAdvanced ? "▾" : "▸"}
                </span>
                <span>Advanced (API format, auth, base URL)</span>
              </button>
            </div>

            {connDraft.showAdvanced && (
              <div className="flex flex-col gap-3 rounded-md border border-[var(--border)] bg-[var(--bg)]/40 p-2.5">
                <div className="grid grid-cols-3 gap-3">
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-metadata)]">API Format</span>
                    <select
                      aria-label="API format"
                      className={selectCls}
                      value={connDraft.kind}
                      onChange={(e) =>
                        setConnDraft({ ...connDraft, kind: e.target.value as ModelConnectionKind })
                      }
                    >
                      <option value="multi">Universal (Claude + Codex + OpenCode)</option>
                      <option value="anthropic">Anthropic (Claude / OpenCode)</option>
                      <option value="openai">OpenAI (Codex / OpenCode)</option>
                    </select>
                  </label>

                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-metadata)]">Auth Mode</span>
                    <select
                      aria-label="Auth mode"
                      className={selectCls}
                      value={connDraft.authMode}
                      onChange={(e) =>
                        setConnDraft({
                          ...connDraft,
                          authMode: e.target.value as ModelConnectionAuthMode,
                        })
                      }
                    >
                      <option value="api-key">API Key</option>
                      <option value="bearer">Bearer Token</option>
                      <option value="none">None (Local)</option>
                    </select>
                  </label>

                  {(connDraft.kind === "openai" || connDraft.kind === "multi") && (
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-[var(--text-metadata)]">Codex Wire API</span>
                      <select
                        aria-label="Wire API"
                        className={selectCls}
                        value={connDraft.wireApi}
                        onChange={(e) =>
                          setConnDraft({ ...connDraft, wireApi: e.target.value as OpenAiWireApi })
                        }
                      >
                        <option value="responses">Responses (recommended)</option>
                        <option value="chat">Chat Completions (legacy)</option>
                      </select>
                    </label>
                  )}
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-metadata)]">
                    {connDraft.kind === "multi" ? "Anthropic Base URL" : "Base URL"}
                  </span>
                  <input
                    type="text"
                    aria-label="Base URL"
                    className={inputCls}
                    value={connDraft.baseURL}
                    placeholder="https://openrouter.ai/api"
                    onChange={(e) => setConnDraft({ ...connDraft, baseURL: e.target.value })}
                  />
                </label>

                {connDraft.kind === "multi" && (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-[var(--text-metadata)]">
                      OpenAI / Codex Base URL
                    </span>
                    <input
                      type="text"
                      aria-label="OpenAI base URL"
                      className={inputCls}
                      value={connDraft.openaiBaseURL}
                      placeholder={connDraft.baseURL ? `${connDraft.baseURL.replace(/\/+$/, "")}/v1` : "https://openrouter.ai/api/v1"}
                      onChange={(e) => setConnDraft({ ...connDraft, openaiBaseURL: e.target.value })}
                    />
                  </label>
                )}
              </div>
            )}

            {connError && (
              <p className="text-[11.5px] text-[var(--danger,#e5484d)]">{connError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                className={ghostBtnCls}
                onClick={() => {
                  setConnDraft(null);
                  setConnError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className={primaryBtnCls}
                disabled={connSaving || !connDraft.name.trim() || !connDraft.baseURL.trim()}
                onClick={() => void handleSaveConnection()}
              >
                {connSaving ? "Saving…" : "Save connection"}
              </button>
            </div>
          </div>
          );
        })()}
      </div>

      {/* 2. Named Harness Profiles */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--text-faint)]">
              Named Harness Profiles
            </h3>
            <p className="mt-1 text-[11.5px] leading-[1.45] text-[var(--text-metadata)]">
              Pair any harness with a Model Connection, default model, or isolated account folder. Profiles appear in every agent picker for both Terminal and Chat without modifying global CLI configs.
            </p>
          </div>
          {!profDraft && (
            <button
              type="button"
              className={ghostBtnCls + " shrink-0"}
              onClick={() => {
                setProfError(null);
                setProfDraft(newProfileDraft());
              }}
            >
              + Add profile
            </button>
          )}
        </div>

        {profiles.length > 0 && (
          <div className="overflow-hidden rounded-md border border-[var(--border)]">
            {profiles.map((prof, idx) => {
              const conn = prof.connectionId ? connectionById.get(prof.connectionId) : undefined;
              const boundAcct = prof.accountId ? accounts.find((a) => a.id === prof.accountId) : undefined;
              const details = [
                harnessDisplayName(prof.harnessId),
                conn ? `Routed via ${conn.name} (sign-in not used)` : undefined,
                !conn && boundAcct ? `Sign-in: ${boundAcct.label}` : undefined,
                prof.defaultModel ?? conn?.defaultModel,
              ].filter(Boolean);
              return (
                <div
                  key={prof.id}
                  className={`flex items-center justify-between gap-3 px-3 py-2.5 ${
                    idx > 0 ? "border-t border-[var(--border)]" : ""
                  } ${prof.enabled ? "" : "opacity-55"}`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <img
                      src={agentIcon(prof.harnessId)}
                      alt=""
                      width={18}
                      height={18}
                      className="shrink-0 object-contain"
                      draggable={false}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {prof.label}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-metadata)]">
                        {details.join(" · ")}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2.5">
                    <button
                      type="button"
                      className="text-[11.5px] text-[var(--text-metadata)] hover:text-[var(--text-primary)]"
                      onClick={() =>
                        void saveProfile({
                          id: prof.id,
                          harnessId: prof.harnessId,
                          label: prof.label,
                          connectionId: prof.connectionId ?? null,
                          accountId: prof.accountId ?? null,
                          defaultModel: prof.defaultModel,
                          customModels: prof.customModels,
                          env: prof.env,
                          enabled: !prof.enabled,
                        })
                      }
                    >
                      {prof.enabled ? "Disable" : "Enable"}
                    </button>
                    <button
                      type="button"
                      className="text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      onClick={() => {
                        setProfError(null);
                        setProfDraft(draftFromProfile(prof));
                      }}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={dangerTextBtnCls}
                      onClick={() => void deleteProfile(prof.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {profiles.length === 0 && !profDraft && (
          <div className="rounded-md border border-dashed border-[var(--border)] px-3 py-3 text-[12px] text-[var(--text-metadata)]">
            No custom profiles yet. Create profiles like <span className="text-[var(--text-secondary)]">Claude · OpenRouter</span>, <span className="text-[var(--text-secondary)]">Codex · Ollama</span>, or <span className="text-[var(--text-secondary)]">Claude · Work</span>.
          </div>
        )}

        {profDraft && (
          <div className="flex flex-col gap-3 rounded-md border border-[var(--border-hover)] bg-[var(--surface)]/30 p-3">
            <span className="text-[12px] font-medium text-[var(--text-primary)]">
              {profDraft.id ? "Edit profile" : "New profile"}
            </span>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Harness</span>
                <select
                  aria-label="Profile harness"
                  className={selectCls}
                  value={profDraft.harnessId}
                  onChange={(e) => {
                    const nextHarness = e.target.value as ProfileHarnessId;
                    const currentConn = profDraft.connectionId
                      ? connectionById.get(profDraft.connectionId)
                      : undefined;
                    const keepConn =
                      currentConn && connectionCompatibleWithHarness(currentConn.kind, nextHarness)
                        ? profDraft.connectionId
                        : "";
                    setProfDraft({
                      ...profDraft,
                      harnessId: nextHarness,
                      connectionId: keepConn,
                    });
                  }}
                >
                  {PROFILE_HARNESS_IDS.map((id) => (
                    <option key={id} value={id}>
                      {harnessDisplayName(id)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Profile Label</span>
                <input
                  type="text"
                  aria-label="Profile label"
                  className={inputCls}
                  value={profDraft.label}
                  placeholder="e.g. Claude · OpenRouter"
                  onChange={(e) => setProfDraft({ ...profDraft, label: e.target.value })}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Model Connection</span>
                {harnessSupportsConnections(profDraft.harnessId) ? (
                  <select
                    aria-label="Model connection"
                    className={selectCls}
                    value={profDraft.connectionId}
                    onChange={(e) => {
                      const nextConnId = e.target.value;
                      const pickedConn = nextConnId ? connectionById.get(nextConnId) : undefined;
                      const autoLabel =
                        !profDraft.label.trim() && pickedConn
                          ? `${harnessDisplayName(profDraft.harnessId).replace(" Code", "")} · ${pickedConn.name}`
                          : profDraft.label;
                      setProfDraft({
                        ...profDraft,
                        connectionId: nextConnId,
                        label: autoLabel,
                      });
                    }}
                  >
                    <option value="">Built-in subscription / default</option>
                    {compatibleConnections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.kind})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="rounded-md border border-[var(--border)] bg-[var(--surface)]/30 px-2.5 py-1.5 text-[11.5px] text-[var(--text-metadata)]">
                    Uses built-in Antigravity multi-model account
                  </div>
                )}
              </label>

              <div className="flex flex-col gap-1">
                <span className="text-[11px] text-[var(--text-metadata)]">Default Model (optional)</span>
                <ModelPickerCombobox
                  ariaLabel="Profile default model"
                  value={profDraft.defaultModel}
                  placeholder={
                    (profDraft.connectionId
                      ? connectionById.get(profDraft.connectionId)?.defaultModel
                      : undefined) ?? "Harness default"
                  }
                  onChange={(nextModel) => setProfDraft({ ...profDraft, defaultModel: nextModel })}
                  endpointKey={profDraft.connectionId || "builtin"}
                  discoveryRequest={
                    profDraft.connectionId ? { connectionId: profDraft.connectionId } : null
                  }
                />
              </div>
            </div>

            {isAccountHarnessId(profDraft.harnessId) && (
              profDraft.connectionId ? (
                <div className="rounded-md border border-sky-500/25 bg-sky-500/10 px-2.5 py-2 text-[11px] text-sky-200">
                  Routed via {connectionById.get(profDraft.connectionId)?.name ?? "Model Connection"} — subscription sign-in is not used for this profile.
                </div>
              ) : isParallelAccountHarnessId(profDraft.harnessId) ? (
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-[var(--text-metadata)]">
                    Subscription Sign-in (optional — defaults to active harness sign-in)
                  </span>
                  <select
                    aria-label="Subscription sign-in"
                    className={selectCls}
                    value={profDraft.accountId}
                    onChange={(e) => setProfDraft({ ...profDraft, accountId: e.target.value })}
                  >
                    <option value="">Follow active default sign-in</option>
                    {accounts
                      .filter((a) => a.harness === profDraft.harnessId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                          {a.email ? ` (${a.email})` : ""}
                          {a.isDefault ? " ★" : ""}
                        </option>
                      ))}
                  </select>
                </label>
              ) : (
                <div className="rounded-md border border-[var(--border)] bg-[var(--surface)]/40 px-2.5 py-2 text-[11px] text-[var(--text-secondary)]">
                  Antigravity uses one active Google sign-in at a time. Switch accounts in Settings → Sign-ins or the Notch Island.
                </div>
              )
            )}

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-[var(--text-metadata)]">
                Extra Environment Variables (optional, one KEY=VALUE per line — e.g. Bedrock / Vertex)
              </span>
              <textarea
                aria-label="Extra environment variables"
                rows={2}
                className={inputCls + " font-mono text-[11.5px]"}
                value={profDraft.envText}
                placeholder={"CLAUDE_CODE_USE_BEDROCK=1\nAWS_REGION=us-east-1"}
                onChange={(e) => setProfDraft({ ...profDraft, envText: e.target.value })}
              />
            </label>

            {profError && (
              <p className="text-[11.5px] text-[var(--danger,#e5484d)]">{profError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                className={ghostBtnCls}
                onClick={() => {
                  setProfDraft(null);
                  setProfError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className={primaryBtnCls}
                disabled={profSaving || !profDraft.label.trim()}
                onClick={() => void handleSaveProfile()}
              >
                {profSaving ? "Saving…" : "Save profile"}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
