import { useEffect, useState, type FormEvent } from "react";
import type { HostHealthState, HostStatusV1, PullIntentStatus, PullOnWakeIntentV1 } from "../../shared/host-contract";
import { useT } from "../i18n/useT";
import { useAlwaysOnHostStore, type AlwaysOnHostState } from "../stores/alwaysOnHostStore";
import { useNotificationStore } from "../stores/notificationStore";
import { Button, EmptyState, Field, SectionHeader, Segmented, StatusChip, TextInput, type ChipTone } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

const MONO_STYLE = { fontFamily: '"Geist Mono", monospace' } as const;
const REFRESH_MS = 10_000;
/** Lines the heading up with the rest of the settings column. */
const HEAD = "!px-0 !pt-0";
const CARD = "rounded-lg border border-[var(--border)] bg-[var(--surface)]";

type HostMode = "local" | "remote";
type ServicePlatform = "darwin" | "linux";

const STATE_TONE: Record<HostHealthState, ChipTone> = {
  running: "live",
  stopped: "neutral",
  unreachable: "warn",
  unauthorized: "error",
  unknown: "warn",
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

/** The user's own always-on host: is it running, where it is, what waits for it. */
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
  const working = (status?.activeTerminals ?? 0) + (status?.activeHandoffs ?? 0);

  return (
    <div className="flex flex-col gap-6" data-settings-section="host">
      {!hideHeader && (
        <div className="flex flex-col gap-1">
          <span className="tc-body-sm text-[var(--text-primary)]">{words.title}</span>
          <span className="tc-meta">{words.subtitle}</span>
        </div>
      )}

      <section aria-label={words.status}>
        <SectionHeader
          label={words.status}
          className={HEAD}
          action={
            <Button size="sm" tone="quiet" busy={loading} disabled={busy !== null} onClick={() => void props.refresh()}>
              {words.refresh}
            </Button>
          }
        />
        <div className={`flex flex-col gap-3 p-4 ${CARD}`} data-host-status={status?.state ?? "loading"}>
          <div className="flex items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-2">
              <span className="tc-body-sm truncate text-[var(--text-primary)]">{status?.label || (local ? words.thisMac : words.remoteHost)}</span>
              <StatusChip tone={status ? STATE_TONE[status.state] : "neutral"}>{status ? words.states[status.state] : words.checking}</StatusChip>
            </div>
            {local && status && (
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
            )}
          </div>
          {status && <HostFacts status={status} />}
          {status?.error && <span className="tc-meta text-[var(--status-err-ink)]">{status.error}</span>}
          {status?.state === "stopped" && <span className="tc-meta">{words.stoppedHint}</span>}
        </div>
        {error && errorFrom !== "connect" && (
          <p className="tc-field-error mt-2" role="alert">
            {error}
          </p>
        )}
      </section>

      <HostConnection {...props} />

      <section aria-label={words.queue}>
        <SectionHeader label={words.queue} count={open.length || undefined} className={HEAD} />
        <p className="tc-meta mb-2">{words.queueDesc}</p>
        {intentsError ? (
          <p className="tc-field-error" role="alert">
            {words.queueFailed(intentsError)}
          </p>
        ) : shown.length > 0 ? (
          <ul className={`flex flex-col divide-y divide-[var(--divider)] ${CARD}`}>
            {shown.map((intent) => (
              <PullIntentRow
                key={intent.intentId}
                intent={intent}
                cancelling={busy === `cancel:${intent.intentId}`}
                disabled={busy !== null}
                onCancel={() => void props.cancelPullIntent(intent.intentId)}
              />
            ))}
          </ul>
        ) : (
          <EmptyState>{running ? words.queueEmpty : words.queueOffline}</EmptyState>
        )}
        {hidden > 0 && <p className="tc-meta mt-2">{words.queueHidden(hidden)}</p>}
      </section>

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
  const running = status.state === "running";
  const facts: Array<[label: string, value: string, mono?: boolean]> = [];
  if (status.baseUrl) facts.push([words.endpoint, status.baseUrl, true]);
  if (status.hostId) facts.push([words.hostId, status.hostId, true]);
  // The counts of a host that didn't answer aren't known, so they aren't shown as zero.
  if (running) {
    if (status.version) facts.push([words.version, status.version, true]);
    if (status.uptimeMs !== null) facts.push([words.uptime, words.duration(Math.floor(status.uptimeMs / 60_000))]);
    facts.push(
      [words.activeTerminals, String(status.activeTerminals)],
      [words.activeHandoffs, String(status.activeHandoffs)],
      [words.pendingPulls, String(status.pendingPullIntents)],
    );
  }
  if (!facts.length) return null;
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1">
      {facts.map(([label, value, mono]) => (
        <div key={label} className="contents">
          <dt className="tc-meta">{label}</dt>
          <dd className="tc-meta break-all text-[var(--text-primary)]" style={mono ? MONO_STYLE : undefined}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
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
    <section aria-label={words.connection}>
      <SectionHeader label={words.connection} className={HEAD} />
      <div className="flex flex-col gap-4">
        <Segmented
          as="radio"
          fill
          label={words.connection}
          value={mode}
          onChange={setPicked}
          options={[
            { value: "local", label: words.modeLocal },
            { value: "remote", label: words.modeRemote },
          ]}
        />
        {mode === "local" ? (
          inUse === "local" ? (
            <span className="tc-meta">{words.localDesc}</span>
          ) : (
            <div className="flex items-center justify-between gap-6">
              <span className="tc-meta">{words.useThisMacDesc}</span>
              <Button
                size="sm"
                busy={busy === "reset"}
                disabled={busy !== null}
                onClick={() => void resetToLocal().then((ok) => ok && clear())}
              >
                {words.useThisMac}
              </Button>
            </div>
          )
        ) : (
          <form className="flex flex-col gap-4" onSubmit={(event) => void connect(event)}>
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
            {error && errorFrom === "connect" && (
              <p className="tc-field-error" role="alert">
                {error}
              </p>
            )}
            <div className="flex justify-end">
              <Button
                type="submit"
                size="sm"
                tone="primary"
                busy={busy === "connect"}
                disabled={busy !== null || !urlValue.trim() || !token.trim()}
              >
                {words.connect}
              </Button>
            </div>
          </form>
        )}
      </div>
    </section>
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
    <li className="flex items-center justify-between gap-4 px-4 py-3" data-pull-intent={intent.intentId}>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-[12px] text-[var(--text-primary)]" style={MONO_STYLE} title={source}>
          {source}
        </span>
        <span className="tc-meta">{words.modes[intent.mode]}</span>
        {result && <span className="tc-meta break-all">{words.result(result)}</span>}
        {intent.reason && <span className="tc-meta break-words">{intent.reason}</span>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <StatusChip tone={INTENT_TONE[intent.status]}>{words.intentStates[intent.status]}</StatusChip>
        {canCancel(intent.status) && (
          <Button size="sm" tone="quiet" busy={cancelling} disabled={disabled} aria-label={words.cancelPull(source)} onClick={onCancel}>
            {words.cancel}
          </Button>
        )}
      </div>
    </li>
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
    <section aria-label={words.service}>
      <SectionHeader label={words.service} className={HEAD} />
      <div className="flex flex-col gap-3">
        <span className="tc-meta">{words.serviceDesc}</span>
        {template && (
          <>
            <Segmented<ServicePlatform>
              as="radio"
              fill
              label={words.servicePlatform}
              value={template.platform}
              onChange={(platform) => void loadServiceTemplate(platform)}
              options={[
                { value: "darwin", label: "macOS launchd" },
                { value: "linux", label: "Linux systemd" },
              ]}
            />
            <Field label={words.installPath}>
              <code className="break-all text-[12px] text-[var(--text-secondary)]" style={MONO_STYLE}>
                {template.installPath}
              </code>
            </Field>
            <Field label={words.installCommand} hint={words.installHint}>
              <div className={`flex items-start justify-between gap-3 p-3 ${CARD}`}>
                <code className="min-w-0 whitespace-pre-wrap break-words text-[12px] text-[var(--text-primary)]" style={MONO_STYLE}>
                  {template.installCommand}
                </code>
                <Button size="sm" tone="quiet" aria-label={words.copyCommand} onClick={() => void copy(template.installCommand)}>
                  {words.copy}
                </Button>
              </div>
            </Field>
            <details>
              <summary className="tc-meta cursor-pointer select-none text-[var(--text-secondary)]">{words.preview}</summary>
              <pre
                className={`mt-2 max-h-64 overflow-auto p-3 text-[11px] leading-[1.5] text-[var(--text-secondary)] ${CARD}`}
                style={MONO_STYLE}
                tabIndex={0}
              >
                {template.content}
              </pre>
            </details>
          </>
        )}
      </div>
    </section>
  );
}
