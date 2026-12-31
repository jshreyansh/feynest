import { useEffect, useState, type FormEvent } from "react";
import type {
  HostAgentSessionV1,
  HostAgentStatus,
  HostAgentType,
  HostHealthState,
  HostMobileStatusV1,
  HostStatusV1,
  PullIntentStatus,
  PullOnWakeIntentV1,
} from "../../shared/host-contract";
import { Bot, CloudDownload, GitBranch, Laptop, Server, Smartphone } from "lucide-react";
import { useT } from "../i18n/useT";
import { useAlwaysOnHostStore, type AlwaysOnHostState } from "../stores/alwaysOnHostStore";
import { useNotificationStore } from "../stores/notificationStore";
import { PairingCard } from "./settings/PairingCard";
import { AgentTile, Blank, Block, Item, List, Note, OptionCards } from "./settings/settingsKit";
import { Button, Dropdown, Field, Segmented, StatusChip, Switch, TextInput, type ChipTone } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

const MONO_STYLE = { fontFamily: "var(--font-mono)" } as const;
const REFRESH_MS = 10_000;
type HostMode = "local" | "remote";
type ServicePlatform = "darwin" | "linux";

const STATE_TONE: Record<HostHealthState, ChipTone> = {
  running: "live",
  stopped: "neutral",
  unreachable: "warn",
  unauthorized: "error",
  unknown: "warn",
};

const AGENT_TONE: Record<HostAgentStatus, ChipTone> = {
  starting: "info",
  running: "live",
  waiting: "ask",
  idle: "ok",
  stopped: "neutral",
  error: "error",
};

const INTENT_TONE: Record<PullIntentStatus, ChipTone> = {
  pending: "neutral",
  waiting_host: "neutral",
  accepted: "info",
  running: "live",
  needs_review: "ask",
  completed: "ok",
  failed: "error",
  expired: "neutral",
  cancelled: "neutral",
};

const AGENT_OPTIONS: ReadonlyArray<{ value: HostAgentType; label: string }> = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "antigravity", label: "Antigravity" },
  { value: "opencode", label: "OpenCode" },
];

const AGENT_LABEL: Record<HostAgentType, string> = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
};

/** The host starts on these by itself, so they can still be taken back. */
const canCancel = (status: PullIntentStatus) => status === "pending" || status === "waiting_host";

const FINISHED: readonly PullIntentStatus[] = ["completed", "failed", "expired", "cancelled"];
const FINISHED_SHOWN = 10;

/** What still needs something first, newest on top, then the latest finished ones. */
function arrangeIntents(intents: readonly PullOnWakeIntentV1[]) {
  const newest = [...intents].sort((a, b) => b.updatedAt - a.updatedAt);
  const open = newest.filter((intent) => !FINISHED.includes(intent.status));
  const finished = newest.filter((intent) => FINISHED.includes(intent.status));
  return { open, shown: [...open, ...finished.slice(0, FINISHED_SHOWN)], hidden: Math.max(0, finished.length - FINISHED_SHOWN) };
}

function folderLabel(fullPath: string): string {
  const parts = fullPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || fullPath;
}

/** The user's own always-on host: is it running, what agents it runs, where it is, what waits for it. */
export function AlwaysOnHostSettings({ hideHeader = false }: { hideHeader?: boolean } = {}) {
  const state = useAlwaysOnHostStore();
  const { refresh, loadServiceTemplate } = state;
  const available = Boolean(window.feynest?.alwaysOnHost);

  useEffect(() => {
    if (!available) return;
    void refresh();
    void loadServiceTemplate();
    const timer = setInterval(() => void refresh({ quiet: true }), REFRESH_MS);
    return () => clearInterval(timer);
  }, [available, refresh, loadServiceTemplate]);

  if (!available) return null;
  return <AlwaysOnHostView {...state} hideHeader={hideHeader} />;
}

export type AlwaysOnHostViewProps = Omit<AlwaysOnHostState, "enqueuePullIntent"> & {
  hideHeader?: boolean;
  /** Which connection choice to show first; the host in use unless given. */
  initialMode?: HostMode;
};

export function AlwaysOnHostView(props: AlwaysOnHostViewProps) {
  const { config, status, intents, intentsError, loading, busy, error, errorFrom, hideHeader = false } = props;
  const words = useT().host;
  const [stopping, setStopping] = useState(false);
  const local = config?.isLocal ?? true;
  const running = status?.state === "running";
  const { open, shown, hidden } = arrangeIntents(intents);
  const showAgents = running || props.agents.length > 0 || props.agentsError !== null;
  const showQueue = running || intents.length > 0 || intentsError !== null;
  const working = (status?.activeTerminals ?? 0) + (status?.activeHandoffs ?? 0);
  const statusErrorVisible =
    error &&
    errorFrom !== "connect" &&
    errorFrom !== "start-agent" &&
    errorFrom !== "mobile-toggle" &&
    errorFrom !== "mobile-pair" &&
    errorFrom !== "mobile-cancel";

  return (
    <div className="flex flex-col gap-6" data-settings-section="host">
      {!hideHeader && (
        <div className="flex flex-col gap-1">
          <span className="tc-body-sm text-[var(--text-primary)]">{words.title}</span>
          <span className="tc-meta">{words.subtitle}</span>
        </div>
      )}

      <Block
        title={words.status}
        action={
          <Button size="sm" tone="quiet" busy={loading} disabled={busy !== null} onClick={() => void props.refresh()}>
            {words.refresh}
          </Button>
        }
      >
        <List>
          <Item
            data-host-status={status?.state ?? "loading"}
            icon={local ? Laptop : Server}
            title={status?.label || (local ? words.thisMac : words.remoteHost)}
            chips={<StatusChip tone={status ? STATE_TONE[status.state] : "neutral"}>{status ? words.states[status.state] : words.checking}</StatusChip>}
            meta={
              status?.error ? <span className="text-[var(--status-err-ink)]">{status.error}</span>
              : status?.state === "stopped" ? words.stoppedHint
              : running && status?.uptimeMs != null ? `${words.uptime} ${words.duration(Math.floor(status.uptimeMs / 60_000))}`
              : undefined
            }
            actions={
              local && status && (
                running ? (
                  <Button
                    size="sm"
                    busy={busy === "stop"}
                    disabled={busy !== null}
                    onClick={() => (working > 0 ? setStopping(true) : void props.stopLocal())}
                  >
                    {words.stop}
                  </Button>
                ) : (
                  <Button size="sm" tone="primary" busy={busy === "start"} disabled={busy !== null} onClick={() => void props.startLocal()}>
                    {words.start}
                  </Button>
                )
              )
            }
          />
          {status && <HostFacts status={status} />}
        </List>
        {statusErrorVisible && <Note tone="err" role="alert">{error}</Note>}
      </Block>

      {/* A stopped host has three empty lists. One card says what they're for. */}
      {!running && (
        <Block title={words.whenRunning}>
          <List>
            {!showAgents && <Item icon={Bot} title={words.agentsSection} meta={words.agentsOffline} muted />}
            <Item icon={Smartphone} title={words.mobileSection} meta={words.mobileOffline} muted />
            {!showQueue && <Item icon={CloudDownload} title={words.queue} meta={words.queueOffline} muted />}
          </List>
        </Block>
      )}

      {showAgents && (
        <HostAgentsSection
          running={running}
          agents={props.agents}
          folders={props.agentFolders}
          agentsError={props.agentsError}
          busy={busy}
          error={error}
          errorFrom={errorFrom}
          startAgent={props.startAgent}
          stopAgent={props.stopAgent}
        />
      )}

      {running && (
        <HostMobileSection
          mobile={props.mobile}
          busy={busy}
          error={error}
          errorFrom={errorFrom}
          setMobileEnabled={props.setMobileEnabled}
          startMobilePairing={props.startMobilePairing}
          cancelMobilePairing={props.cancelMobilePairing}
        />
      )}

      {showQueue && (
        <Block title={words.queue} count={open.length} hint={words.queueDesc}>
          {intentsError ? (
            <Note tone="err" role="alert">{words.queueFailed(intentsError)}</Note>
          ) : shown.length > 0 ? (
            <List>
              {shown.map((intent) => (
                <PullIntentRow
                  key={intent.intentId}
                  intent={intent}
                  cancelling={busy === `cancel:${intent.intentId}`}
                  disabled={busy !== null}
                  onCancel={() => void props.cancelPullIntent(intent.intentId)}
                />
              ))}
            </List>
          ) : (
            <Blank icon={CloudDownload} title={words.queueEmpty} />
          )}
          {hidden > 0 && <p className="tc-meta px-1">{words.queueHidden(hidden)}</p>}
        </Block>
      )}

      <HostConnection {...props} />

      <HostService template={props.template} loadServiceTemplate={props.loadServiceTemplate} />

      <ConfirmDialog
        open={stopping}
        title={words.stopTitle}
        body={words.stopBody(status?.activeTerminals ?? 0, status?.activeHandoffs ?? 0)}
        confirmLabel={words.stop}
        confirmTone="danger"
        onCancel={() => setStopping(false)}
        onConfirm={() => {
          setStopping(false);
          void props.stopLocal();
        }}
      />
    </div>
  );
}

function HostFacts({ status }: { status: HostStatusV1 }) {
  const words = useT().host;
  // The counts of a host that didn't answer aren't known, so they aren't shown as zero.
  const running = status.state === "running";
  const counts: Array<[string, number]> = running
    ? [
        [words.activeTerminals, status.activeTerminals],
        ...(status.activeAgents !== undefined ? [[words.activeAgents, status.activeAgents] as [string, number]] : []),
        [words.activeHandoffs, status.activeHandoffs],
        [words.pendingPulls, status.pendingPullIntents],
      ]
    : [];
  const facts = [
    [words.endpoint, status.baseUrl],
    [words.hostId, status.hostId],
    [words.version, running ? status.version : null],
  ].filter((fact): fact is [string, string] => Boolean(fact[1]));
  return (
    <>
      {counts.length > 0 && (
        <dl className="st-stats">
          {counts.map(([label, value]) => (
            <div key={label} data-zero={value === 0 ? "" : undefined}>
              <dd>{value}</dd>
              <dt>{label}</dt>
            </div>
          ))}
        </dl>
      )}
      {facts.length > 0 && (
        <dl className="flex flex-wrap gap-x-6 gap-y-1 px-3.5 py-2.5">
          {facts.map(([label, value]) => (
            <div key={label} className="flex min-w-0 items-baseline gap-2">
              <dt className="tc-meta">{label}</dt>
              <dd className="st-code break-all">{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </>
  );
}

function HostAgentsSection({
  running,
  agents,
  folders,
  agentsError,
  busy,
  error,
  errorFrom,
  startAgent,
  stopAgent,
}: {
  running: boolean;
  agents: HostAgentSessionV1[];
  folders: string[];
  agentsError: string | null;
  busy: AlwaysOnHostState["busy"];
  error: string | null;
  errorFrom: AlwaysOnHostState["errorFrom"];
  startAgent: AlwaysOnHostState["startAgent"];
  stopAgent: AlwaysOnHostState["stopAgent"];
}) {
  const words = useT().host;
  const [harness, setHarness] = useState<HostAgentType>("claude");
  const [pickedFolder, setPickedFolder] = useState<string>("");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const effectiveFolder = pickedFolder || folders[0] || "";
  const liveCount = agents.filter((a) => a.running).length;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy !== null || !effectiveFolder.trim()) return;
    const ok = await startAgent({
      agent: harness,
      cwd: effectiveFolder.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
    });
    if (ok) {
      setName("");
      setPrompt("");
    }
  };

  return (
    <Block title={words.agentsSection} count={liveCount} hint={words.agentsDesc}>
      {agentsError ? (
        <Note tone="err" role="alert">{words.agentsFailed(agentsError)}</Note>
      ) : agents.length > 0 ? (
        <List>
          {agents.map((agent) => (
            <HostAgentRow
              key={agent.sessionKey}
              agent={agent}
              stopping={busy === `stop-agent:${agent.sessionKey}`}
              disabled={busy !== null}
              onStop={() => void stopAgent(agent.sessionKey)}
            />
          ))}
        </List>
      ) : (
        <span className="tc-meta px-1">{running ? words.agentsEmpty : words.agentsOffline}</span>
      )}

      {running && (
        <form className="st-list" onSubmit={(event) => void submit(event)}>
          <div className="st-form">
            <OptionCards
              label={words.agentHarness}
              columns={4}
              value={harness}
              onChange={setHarness}
              options={AGENT_OPTIONS.map((o) => ({ ...o, tile: <AgentTile agent={o.value} name={o.label} /> }))}
            />
            <Field label={words.agentFolder} htmlFor="always-on-host-agent-folder" hint={words.agentFolderHint}>
              {folders.length > 0 ? (
                <Dropdown
                  label={words.agentFolder}
                  value={effectiveFolder}
                  onChange={setPickedFolder}
                  options={folders.map((folder) => ({ value: folder, label: folderLabel(folder), detail: folder }))}
                  size="md"
                />
              ) : (
                <TextInput
                  id="always-on-host-agent-folder"
                  value={pickedFolder}
                  onChange={(event) => setPickedFolder(event.target.value)}
                  placeholder={words.agentFolderPlaceholder}
                  spellCheck={false}
                  maxLength={4096}
                  style={MONO_STYLE}
                />
              )}
            </Field>
            <div className="grid grid-cols-[2fr_3fr] gap-3">
              <Field label={words.agentName} htmlFor="always-on-host-agent-name">
                <TextInput
                  id="always-on-host-agent-name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={words.agentNamePlaceholder}
                  maxLength={80}
                />
              </Field>
              <Field label={words.agentPrompt} htmlFor="always-on-host-agent-prompt">
                <TextInput
                  id="always-on-host-agent-prompt"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder={words.agentPromptPlaceholder}
                  maxLength={4000}
                />
              </Field>
            </div>
            {error && errorFrom === "start-agent" && <Note tone="err" role="alert">{error}</Note>}
          </div>
          <div className="st-form-foot">
            <Button type="submit" size="sm" tone="primary" busy={busy === "start-agent"} disabled={busy !== null || !effectiveFolder.trim()}>
              {words.startAgent}
            </Button>
          </div>
        </form>
      )}
    </Block>
  );
}

function HostAgentRow({
  agent,
  stopping,
  disabled,
  onStop,
}: {
  agent: HostAgentSessionV1;
  stopping: boolean;
  disabled: boolean;
  onStop: () => void;
}) {
  const words = useT().host;
  return (
    <Item
      data-host-agent={agent.sessionKey}
      tile={<AgentTile agent={agent.agent} name={AGENT_LABEL[agent.agent]} />}
      title={agent.name}
      chips={<StatusChip tone={AGENT_TONE[agent.status]}>{words.agentStates[agent.status]}</StatusChip>}
      meta={
        <span className="flex flex-col gap-0.5">
          <span title={agent.cwd}>{AGENT_LABEL[agent.agent]} · {words.agentMode(agent.mode)} · <span className="st-code">{agent.cwd}</span></span>
          {agent.lastReplyPreview && <span className="line-clamp-2 text-[var(--text-secondary)]">{agent.lastReplyPreview}</span>}
          {agent.lastError && <span className="text-[var(--status-err-ink)]">{agent.lastError}</span>}
        </span>
      }
      actions={
        agent.running && (
          <Button size="sm" tone="quiet" busy={stopping} disabled={disabled} aria-label={words.stopAgentLabel(agent.name)} onClick={onStop}>
            {words.stopAgent}
          </Button>
        )
      }
    />
  );
}

function HostMobileSection({
  mobile,
  busy,
  error,
  errorFrom,
  setMobileEnabled,
  startMobilePairing,
  cancelMobilePairing,
}: {
  mobile: HostMobileStatusV1 | null;
  busy: AlwaysOnHostState["busy"];
  error: string | null;
  errorFrom: AlwaysOnHostState["errorFrom"];
  setMobileEnabled: AlwaysOnHostState["setMobileEnabled"];
  startMobilePairing: AlwaysOnHostState["startMobilePairing"];
  cancelMobilePairing: AlwaysOnHostState["cancelMobilePairing"];
}) {
  const t = useT();
  const words = t.host;
  const notify = useNotificationStore((s) => s.notify);
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => notify("info", words.copied),
      () => notify("error", words.copyFailed),
    );
  const mobileError = error && (errorFrom === "mobile-toggle" || errorFrom === "mobile-pair" || errorFrom === "mobile-cancel");
  const enabled = mobile?.enabled === true;

  return (
    <Block title={words.mobileSection} hint={words.mobileDesc}>
      <List>
        <Item
          data-host-mobile={enabled ? "enabled" : "disabled"}
          icon={Smartphone}
          title={words.mobileToggle}
          chips={
            enabled && (
              <StatusChip tone={mobile?.relay === "live" ? "ok" : mobile?.relay === "error" ? "err" : "info"}>
                {(t.sv.topoRelayStates as Record<string, string>)[mobile?.relay ?? "connecting"] ?? mobile?.relay}
              </StatusChip>
            )
          }
          meta={words.mobilePairedCount(mobile?.pairedDevices ?? 0)}
          actions={
            <>
              {enabled && !mobile?.pairing && (
                <Button size="sm" tone="primary" busy={busy === "mobile-pair"} disabled={busy !== null} onClick={() => void startMobilePairing()}>
                  {words.mobilePairButton}
                </Button>
              )}
              <Switch checked={enabled} disabled={busy !== null} label={words.mobileToggle} onChange={(next) => void setMobileEnabled(next)} />
            </>
          }
        />
        {enabled && mobile?.pairing && (
          <div>
            <PairingCard
              link={mobile.pairing.link}
              code={mobile.pairing.code}
              note={<span className="st-code break-all" aria-label={words.mobilePairLink}>{mobile.pairing.link}</span>}
              footer={
                <>
                  <Button size="sm" tone="quiet" onClick={() => void copy(mobile.pairing!.link)}>{words.mobileCopyLink}</Button>
                  <Button size="sm" busy={busy === "mobile-cancel"} disabled={busy !== null} onClick={() => void cancelMobilePairing()}>
                    {words.mobileCancelPair}
                  </Button>
                </>
              }
            />
          </div>
        )}
      </List>
      {mobileError && <Note tone="err" role="alert">{error}</Note>}
    </Block>
  );
}

function HostConnection({ config, busy, error, errorFrom, configureRemote, resetToLocal, initialMode }: AlwaysOnHostViewProps) {
  const words = useT().host;
  const inUse: HostMode = config && !config.isLocal ? "remote" : "local";
  // Null follows the host in use; a choice only opens its side.
  const [picked, setPicked] = useState<HostMode | null>(initialMode ?? null);
  const mode = picked ?? inUse;
  const savedUrl = inUse === "remote" ? (config?.baseUrl ?? "") : "";
  const savedLabel = inUse === "remote" ? (config?.label ?? "") : "";
  const [url, setUrl] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const urlValue = url ?? savedUrl;
  const labelValue = label ?? savedLabel;

  const clear = () => {
    setPicked(null);
    setUrl(null);
    setLabel(null);
    setToken("");
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy !== null || !urlValue.trim() || !token.trim()) return;
    if (await configureRemote({ baseUrl: urlValue.trim(), label: labelValue.trim(), token: token.trim() })) clear();
  };

  return (
    <Block title={words.connection}>
      <OptionCards
        columns={2}
        label={words.connection}
        value={mode}
        onChange={setPicked}
        options={[
          { value: "local", label: words.modeLocal, hint: words.modeLocalHint, tile: <span className="st-tile" aria-hidden="true"><Laptop size={16} strokeWidth={1.5} /></span> },
          { value: "remote", label: words.modeRemote, hint: words.modeRemoteHint, tile: <span className="st-tile" aria-hidden="true"><Server size={15} strokeWidth={1.5} /></span> },
        ]}
      />
      {mode === "local" ? (
          inUse === "local" ? (
            <span className="tc-meta px-1">{words.localDesc}</span>
          ) : (
            <Note
              action={
                <Button size="sm" busy={busy === "reset"} disabled={busy !== null} onClick={() => void resetToLocal().then((ok) => ok && clear())}>
                  {words.useThisMac}
                </Button>
              }
            >
              {words.useThisMacDesc}
            </Note>
          )
        ) : (
          <form className="st-list" onSubmit={(event) => void connect(event)}>
            <div className="st-form">
            <Field label={words.url} htmlFor="always-on-host-url" hint={words.urlHint}>
              <TextInput
                id="always-on-host-url"
                value={urlValue}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://host.example.com"
                autoComplete="off"
                spellCheck={false}
                maxLength={2048}
                style={MONO_STYLE}
              />
            </Field>
            <Field label={words.name} htmlFor="always-on-host-label">
              <TextInput
                id="always-on-host-label"
                value={labelValue}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={words.namePlaceholder}
                maxLength={80}
              />
            </Field>
            <Field
              label={words.token}
              htmlFor="always-on-host-token"
              hint={inUse === "remote" && config?.hasToken ? words.tokenSavedHint : words.tokenHint}
            >
              <TextInput
                id="always-on-host-token"
                type="password"
                value={token}
                onChange={(event) => setToken(event.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                maxLength={4096}
                style={MONO_STYLE}
              />
            </Field>
            {error && errorFrom === "connect" && <Note tone="err" role="alert">{error}</Note>}
            </div>
            <div className="st-form-foot">
              <Button type="submit" size="sm" tone="primary" busy={busy === "connect"} disabled={busy !== null || !urlValue.trim() || !token.trim()}>
                {words.connect}
              </Button>
            </div>
          </form>
        )}
    </Block>
  );
}

function PullIntentRow({
  intent,
  cancelling,
  disabled,
  onCancel,
}: {
  intent: PullOnWakeIntentV1;
  cancelling: boolean;
  disabled: boolean;
  onCancel: () => void;
}) {
  const words = useT().host;
  const commit = intent.commitOid?.slice(0, 8);
  const source = [intent.remoteBranch, commit].filter(Boolean).join(" @ ") || words.noSource;
  const result = intent.resultBranch ?? intent.resultWorktreePath;
  return (
    <Item
      data-pull-intent={intent.intentId}
      icon={GitBranch}
      muted={intent.status === "cancelled" || intent.status === "expired"}
      title={<span title={source} style={MONO_STYLE}>{source}</span>}
      chips={<StatusChip tone={INTENT_TONE[intent.status]}>{words.intentStates[intent.status]}</StatusChip>}
      meta={
        <span className="flex flex-col gap-0.5">
          <span>{words.modes[intent.mode]}{result && ` · ${words.result(result)}`}</span>
          {intent.reason && <span className="text-[var(--text-secondary)]">{intent.reason}</span>}
        </span>
      }
      actions={
        canCancel(intent.status) && (
          <Button size="sm" tone="quiet" busy={cancelling} disabled={disabled} aria-label={words.cancelPull(source)} onClick={onCancel}>
            {words.cancel}
          </Button>
        )
      }
    />
  );
}

function HostService({ template, loadServiceTemplate }: Pick<AlwaysOnHostState, "template" | "loadServiceTemplate">) {
  const words = useT().host;
  const notify = useNotificationStore((s) => s.notify);
  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => notify("info", words.copied),
      () => notify("error", words.copyFailed),
    );
  return (
    <Block
      title={words.service}
      hint={words.serviceDesc}
      action={
        template && (
          <Segmented<ServicePlatform>
            as="radio"
            label={words.servicePlatform}
            value={template.platform}
            onChange={(platform) => void loadServiceTemplate(platform)}
            options={[
              { value: "darwin", label: "macOS launchd" },
              { value: "linux", label: "Linux systemd" },
            ]}
          />
        )
      }
    >
      {template && (
        <div className="st-list">
          <div className="st-codebox">
            <div className="flex items-center justify-between gap-3">
              <span className="st-card-title">{words.installCommand}</span>
              <Button size="sm" aria-label={words.copyCommand} onClick={() => void copy(template.installCommand)}>{words.copy}</Button>
            </div>
            <pre tabIndex={0}>{template.installCommand}</pre>
            <span className="tc-meta">{words.installHint}</span>
          </div>
          <details className="st-codebox">
            <summary className="flex cursor-pointer select-none items-baseline gap-2">
              <span className="st-card-title">{words.preview}</span>
              <span className="st-code min-w-0 truncate" title={`${words.installPath}: ${template.installPath}`}>{template.installPath}</span>
            </summary>
            <pre className="mt-2.5 max-h-64" tabIndex={0}>{template.content}</pre>
          </details>
        </div>
      )}
    </Block>
  );
}
