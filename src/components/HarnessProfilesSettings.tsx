import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronRight, Cloud, HardDrive } from "lucide-react";
import { findAgentAdapter } from "../../shared/agent-adapters";
import {
  MODEL_CONNECTION_PRESETS,
  PROFILE_HARNESS_IDS,
  canonicalPresetId,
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
import { useT } from "../i18n/useT";
import { ModelPickerCombobox } from "./ModelPickerCombobox";
import { ConnectionsIntro, ProfilesIntro, type ProfileExample } from "./settings/AgentIntros";
import { Block, Item, List, MarkTile, Note, OptionCards } from "./settings/settingsKit";
import { Button, Dropdown, Field, StatusChip, Switch, TextArea, TextInput } from "./ui/parts";

function harnessDisplayName(id: ProfileHarnessId): string {
  return findAgentAdapter(id)?.displayName ?? id;
}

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

/** The agents a kind of connection can run, by their marks. */
function WorksWith({ kind }: { kind: ModelConnectionKind }) {
  const w = useT().cx.profiles;
  const ids = PROFILE_HARNESS_IDS.filter((id) => connectionCompatibleWithHarness(kind, id));
  const words = w.worksWith(ids.map(harnessDisplayName).join(", "));
  return (
    <span className="flex items-center gap-1" role="img" aria-label={words} title={words}>
      {ids.map((id) => <img key={id} src={agentIcon(id)} alt="" width={14} height={14} className="h-3.5 w-3.5 object-contain" draggable={false} />)}
    </span>
  );
}

export function HarnessProfilesSettings() {
  const w = useT().cx.profiles;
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
  /** An example waiting for the connection it runs on. */
  const [waiting, setWaiting] = useState<ProfileExample | null>(null);
  const formRef = useRef<HTMLDivElement>(null);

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
        if (waiting) startExample(waiting);
      }
    } finally {
      setConnSaving(false);
    }
  };

  const handleSaveProfile = async () => {
    if (!profDraft || profSaving) return;
    setProfError(null);
    const parsedEnv = parseEnvText(profDraft.envText, w.envError);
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

  const openNewConnection = (presetId?: string) => {
    setConnError(null);
    setWaiting(null);
    setConnDraft(newConnectionDraft(presetId));
  };
  /** Opens the profile filled in, or first the connection it needs. */
  function startExample(example: ProfileExample) {
    const conn = useHarnessProfilesStore.getState().connections.find((c) => example.preset && canonicalPresetId(c.presetId) === example.preset);
    if (example.preset && !conn) {
      if (waiting) return setWaiting(null);
      openNewConnection(example.preset);
      setWaiting(example);
      return;
    }
    setWaiting(null);
    setProfError(null);
    setProfDraft({ ...newProfileDraft(), harnessId: example.harnessId, label: example.label, connectionId: conn?.id ?? "" });
  }
  // An example can open a form that is off screen.
  const opened = waiting ? "connection" : profDraft && !profDraft.id ? "profile" : null;
  useEffect(() => {
    if (opened) formRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [opened]);
  const openNewProfile = () => {
    setProfError(null);
    setProfDraft(newProfileDraft());
  };

  const activePreset = connDraft ? findConnectionPreset(connDraft.presetId) : undefined;
  const showApiKeyField = !!connDraft && (connDraft.authMode !== "none" || connDraft.hasExistingSecret);
  const draftConn = profDraft?.connectionId ? connectionById.get(profDraft.connectionId) : undefined;
  const draftAccount = profDraft && !draftConn ? accounts.find((a) => a.id === profDraft.accountId) : undefined;
  const keep = <T extends string>(names: Record<T, string>) => Object.entries(names) as [T, string][];

  return (
    <div className="flex flex-col gap-6">
      <Block
        title={w.connections}
        count={connections.length}
        hint={w.connectionsHint}
        action={
          !connDraft && connections.length > 0 && (
            <Button size="sm" onClick={() => openNewConnection()}>{w.addConnection}</Button>
          )
        }
      >
        {loaded && !encryptionAvailable && <Note tone="warn">{w.noStorage}</Note>}

        {connDraft && (
          <div ref={waiting ? formRef : undefined} className="st-list st-formcard">
            <div className="st-form">
              <div className="flex flex-col gap-0.5">
                <span className="st-card-title">{connDraft.id ? w.editConnection : w.newConnection}</span>
                {waiting && <p className="tc-meta">{w.connectFirst(waiting.label)}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label={w.provider} hint={activePreset?.hint ?? w.formatDetails[connDraft.kind]}>
                  <Dropdown
                    size="md"
                    label="Connection preset"
                    value={connDraft.presetId}
                    onChange={handleApplyPreset}
                    options={MODEL_CONNECTION_PRESETS.map((preset) => ({ value: preset.id, label: preset.name }))}
                  />
                </Field>
                <Field label={w.name}>
                  <TextInput
                    aria-label="Connection name"
                    value={connDraft.name}
                    placeholder={w.namePlaceholder}
                    onChange={(e) => setConnDraft({ ...connDraft, name: e.target.value })}
                  />
                </Field>
              </div>
              <div className={`grid gap-3 ${showApiKeyField ? "grid-cols-2" : "grid-cols-1"}`}>
                {showApiKeyField && (
                  <Field
                    label={connDraft.authMode === "none" ? w.apiKeyOptional : w.apiKey}
                    hint={
                      connDraft.hasExistingSecret && !connDraft.clearSecret && (
                        <button
                          type="button"
                          className="underline underline-offset-2 hover:text-[var(--text-primary)]"
                          onClick={() => setConnDraft({ ...connDraft, clearSecret: true, apiKey: "" })}
                        >
                          {w.clearKey}
                        </button>
                      )
                    }
                  >
                    <TextInput
                      type="password"
                      aria-label="API key"
                      value={connDraft.apiKey}
                      disabled={connDraft.clearSecret}
                      placeholder={
                        connDraft.clearSecret ? w.keyWillClear
                        : connDraft.hasExistingSecret ? w.keepKey(connDraft.secretHint ?? "••••")
                        : (activePreset?.keyPlaceholder ?? "...")
                      }
                      onChange={(e) => setConnDraft({ ...connDraft, apiKey: e.target.value, clearSecret: false })}
                    />
                  </Field>
                )}
                <Field label={w.model}>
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
                </Field>
              </div>
            </div>

            <button
              type="button"
              aria-expanded={connDraft.showAdvanced}
              className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors duration-quick hover:bg-[var(--fill-hover)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
              onClick={() => setConnDraft({ ...connDraft, showAdvanced: !connDraft.showAdvanced })}
            >
              <ChevronRight size={14} strokeWidth={1.75} aria-hidden="true" className={`text-[var(--text-muted)] transition-transform duration-quick ${connDraft.showAdvanced ? "rotate-90" : ""}`} />
              <span className="st-card-title">{w.advanced}</span>
              <span className="tc-meta">{w.advancedHint}</span>
            </button>

            {connDraft.showAdvanced && (
              <div className="st-form">
                <div className="grid grid-cols-3 gap-3">
                  <Field label={w.format}>
                    <Dropdown
                      size="md"
                      label="API format"
                      value={connDraft.kind}
                      onChange={(kind) => setConnDraft({ ...connDraft, kind })}
                      options={keep<ModelConnectionKind>(w.formats).map(([value, label]) => ({ value, label, detail: w.formatDetails[value] }))}
                    />
                  </Field>
                  <Field label={w.auth}>
                    <Dropdown
                      size="md"
                      label="Auth mode"
                      value={connDraft.authMode}
                      onChange={(authMode) => setConnDraft({ ...connDraft, authMode })}
                      options={keep<ModelConnectionAuthMode>(w.auths).map(([value, label]) => ({ value, label }))}
                    />
                  </Field>
                  {(connDraft.kind === "openai" || connDraft.kind === "multi") && (
                    <Field label={w.wire}>
                      <Dropdown
                        size="md"
                        label="Wire API"
                        value={connDraft.wireApi}
                        onChange={(wireApi) => setConnDraft({ ...connDraft, wireApi })}
                        options={keep<OpenAiWireApi>(w.wires).map(([value, label]) => ({ value, label }))}
                      />
                    </Field>
                  )}
                </div>
                <Field label={connDraft.kind === "multi" ? w.anthropicUrl : w.baseUrl}>
                  <TextInput
                    aria-label="Base URL"
                    value={connDraft.baseURL}
                    placeholder="https://openrouter.ai/api"
                    onChange={(e) => setConnDraft({ ...connDraft, baseURL: e.target.value })}
                  />
                </Field>
                {connDraft.kind === "multi" && (
                  <Field label={w.openaiUrl}>
                    <TextInput
                      aria-label="OpenAI base URL"
                      value={connDraft.openaiBaseURL}
                      placeholder={connDraft.baseURL ? `${connDraft.baseURL.replace(/\/+$/, "")}/v1` : "https://openrouter.ai/api/v1"}
                      onChange={(e) => setConnDraft({ ...connDraft, openaiBaseURL: e.target.value })}
                    />
                  </Field>
                )}
              </div>
            )}

            {connError && <p role="alert" className="px-4 py-2.5 text-[length:var(--text-sm)] text-[var(--status-err-ink)]">{connError}</p>}
            <div className="st-form-foot">
              <Button
                size="sm"
                tone="quiet"
                onClick={() => {
                  setConnDraft(null);
                  setWaiting(null);
                  setConnError(null);
                }}
              >
                {w.cancel}
              </Button>
              <Button size="sm" tone="primary" busy={connSaving} disabled={connSaving || !connDraft.name.trim() || !connDraft.baseURL.trim()} onClick={() => void handleSaveConnection()}>
                {w.saveConnection}
              </Button>
            </div>
          </div>
        )}

        {connections.length > 0 ? (
          <List>
            {connections.map((conn) => (
              <Item
                key={conn.id}
                icon={conn.authMode === "none" ? HardDrive : Cloud}
                title={conn.name}
                chips={
                  <>
                    <StatusChip tone={conn.hasSecret ? "ok" : conn.authMode === "none" ? "neutral" : "warn"}>
                      {conn.hasSecret ? w.keySaved : conn.authMode === "none" ? w.noKeyNeeded : w.noKey}
                    </StatusChip>
                    <WorksWith kind={conn.kind} />
                  </>
                }
                meta={[conn.baseURL, conn.defaultModel, conn.hasSecret ? conn.secretHint : null].filter(Boolean).join(" · ")}
                actions={
                  <>
                    <Button
                      size="sm"
                      tone="quiet"
                      aria-label={w.editNamed(conn.name)}
                      onClick={() => {
                        setConnError(null);
                        setWaiting(null);
                        setConnDraft(draftFromConnection(conn));
                      }}
                    >
                      {w.edit}
                    </Button>
                    <Button size="sm" tone="quiet" aria-label={w.removeNamed(conn.name)} onClick={() => void deleteConnection(conn.id)}>{w.remove}</Button>
                  </>
                }
              />
            ))}
          </List>
        ) : (
          !connDraft && (
            <ConnectionsIntro onPick={openNewConnection} action={<Button size="sm" onClick={() => openNewConnection()}>{w.addConnection}</Button>} />
          )
        )}
      </Block>

      <Block
        title={w.profiles}
        count={profiles.length}
        hint={w.profilesHint}
        action={!profDraft && profiles.length > 0 && <Button size="sm" onClick={openNewProfile}>{w.addProfile}</Button>}
      >
        {profDraft && (
          <div ref={waiting ? undefined : formRef} className="st-list st-formcard">
            <div className="st-form">
              <span className="st-card-title">{profDraft.id ? w.editProfile : w.newProfile}</span>
              <OptionCards
                label={w.agent}
                columns={4}
                value={profDraft.harnessId}
                onChange={(next) => {
                    const nextHarness = next;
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
                options={PROFILE_HARNESS_IDS.map((id) => ({
                  value: id,
                  label: harnessDisplayName(id).replace(" Code", ""),
                  tile: <MarkTile src={agentIcon(id)} name={harnessDisplayName(id)} />,
                }))}
              />
              {/* What this profile will be, in one line. */}
              <div className="st-flow" aria-hidden="true">
                <span>{harnessDisplayName(profDraft.harnessId)}</span>
                <ArrowRight size={13} strokeWidth={1.75} />
                <span>{draftConn?.name ?? draftAccount?.label ?? w.builtIn}</span>
                <ArrowRight size={13} strokeWidth={1.75} />
                <span>{profDraft.defaultModel || draftConn?.defaultModel || w.agentDefault}</span>
              </div>
              <Field label={w.label}>
                <TextInput
                  aria-label="Profile label"
                  value={profDraft.label}
                  placeholder={w.labelPlaceholder}
                  onChange={(e) => setProfDraft({ ...profDraft, label: e.target.value })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label={w.connection}
                  hint={
                    !harnessSupportsConnections(profDraft.harnessId) ? w.antigravityBuiltIn
                    : isAccountHarnessId(profDraft.harnessId) && draftConn ? w.routed(draftConn.name)
                    : undefined
                  }
                >
                  <Dropdown
                    size="md"
                    label="Model connection"
                    value={harnessSupportsConnections(profDraft.harnessId) ? profDraft.connectionId : ""}
                    disabled={!harnessSupportsConnections(profDraft.harnessId)}
                    onChange={(next) => {
                      const nextConnId = next;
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
                    options={[{ value: "", label: w.builtIn }, ...compatibleConnections.map((c) => ({ value: c.id, label: c.name, detail: w.formatDetails[c.kind] }))]}
                  />
                </Field>
                <Field label={w.model}>
                <ModelPickerCombobox
                  ariaLabel="Profile default model"
                  value={profDraft.defaultModel}
                  placeholder={
                    (profDraft.connectionId
                      ? connectionById.get(profDraft.connectionId)?.defaultModel
                      : undefined) ?? w.agentDefault
                  }
                  onChange={(nextModel) => setProfDraft({ ...profDraft, defaultModel: nextModel })}
                  endpointKey={profDraft.connectionId || "builtin"}
                  discoveryRequest={
                    profDraft.connectionId ? { connectionId: profDraft.connectionId } : null
                  }
                />
                </Field>
              </div>
              {isAccountHarnessId(profDraft.harnessId) && !profDraft.connectionId && (
                isParallelAccountHarnessId(profDraft.harnessId) ? (
                  <Field label={w.signIn}>
                    <Dropdown
                      size="md"
                      label="Subscription sign-in"
                      value={profDraft.accountId}
                      onChange={(accountId) => setProfDraft({ ...profDraft, accountId })}
                      options={[
                        { value: "", label: w.followDefault },
                        ...accounts
                          .filter((a) => a.harness === profDraft.harnessId)
                          .map((a) => ({ value: a.id, label: a.label, detail: [a.email, a.isDefault ? w.isDefault : null].filter(Boolean).join(" · ") || undefined })),
                      ]}
                    />
                  </Field>
                ) : (
                  <Note>{w.antigravityNote}</Note>
                )
              )}
              <Field label={w.env} hint={w.envHint}>
                <TextArea
                  aria-label="Extra environment variables"
                  rows={2}
                  className="!font-mono"
                  value={profDraft.envText}
                  placeholder={"CLAUDE_CODE_USE_BEDROCK=1\nAWS_REGION=us-east-1"}
                  onChange={(e) => setProfDraft({ ...profDraft, envText: e.target.value })}
                />
              </Field>
              {profError && <Note tone="err" role="alert">{profError}</Note>}
            </div>
            <div className="st-form-foot">
              <Button
                size="sm"
                tone="quiet"
                onClick={() => {
                  setProfDraft(null);
                  setProfError(null);
                }}
              >
                {w.cancel}
              </Button>
              <Button size="sm" tone="primary" busy={profSaving} disabled={profSaving || !profDraft.label.trim()} onClick={() => void handleSaveProfile()}>
                {w.saveProfile}
              </Button>
            </div>
          </div>
        )}

        {profiles.length > 0 ? (
          <List>
            {profiles.map((prof) => {
              const conn = prof.connectionId ? connectionById.get(prof.connectionId) : undefined;
              const account = !conn && prof.accountId ? accounts.find((a) => a.id === prof.accountId) : undefined;
              const flow = [harnessDisplayName(prof.harnessId), conn?.name ?? account?.label, prof.defaultModel ?? conn?.defaultModel].filter(Boolean);
              return (
                <Item
                  key={prof.id}
                  tile={<MarkTile src={agentIcon(prof.harnessId)} name={prof.label} />}
                  muted={!prof.enabled}
                  title={prof.label}
                  meta={flow.join(" → ")}
                  actions={
                    <>
                      <Button
                        size="sm"
                        tone="quiet"
                        aria-label={w.editNamed(prof.label)}
                        onClick={() => {
                          setProfError(null);
                          setProfDraft(draftFromProfile(prof));
                        }}
                      >
                        {w.edit}
                      </Button>
                      <Button size="sm" tone="quiet" aria-label={w.removeNamed(prof.label)} onClick={() => void deleteProfile(prof.id)}>{w.remove}</Button>
                      <Switch
                        checked={prof.enabled}
                        label={w.turnOn(prof.label)}
                        onChange={() =>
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
                      />
                    </>
                  }
                />
              );
            })}
          </List>
        ) : (
          !profDraft && (
            <ProfilesIntro onPick={startExample} action={<Button size="sm" onClick={openNewProfile}>{w.addProfile}</Button>} />
          )
        )}
      </Block>
    </div>
  );
}
