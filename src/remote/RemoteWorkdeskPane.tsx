import { ChevronLeft, Monitor, X } from "lucide-react";
import { useEffect } from "react";
import { remoteKey } from "../../shared/host-protocol";
import { PaneAsideButton, PaneFrame } from "../components/PaneFrame";
import { Button, EmptyState, IconButton, Segmented, StatusChip } from "../components/ui/parts";
import { useT } from "../i18n/useT";
import { canThere, findWorkdesk, type RemoteTab } from "./remoteModel";
import { RemoteAgents, RemoteArtifacts, RemoteTasks } from "./RemoteLists";
import { RemoteThread } from "./RemoteThread";
import { useRemoteStore } from "./remoteStore";

const TABS: readonly RemoteTab[] = ["chat", "agents", "tasks", "artifacts"];

/** A workdesk that lives on another host: its chats, agents, tasks and artifacts, seen and steered from here. */
export function RemoteWorkdeskPane() {
  const t = useT();
  const open = useRemoteStore((s) => s.open);
  const hosts = useRemoteStore((s) => s.hosts);
  const problem = useRemoteStore((s) => s.problem);
  const inDetail = !!open?.task || !!open?.artifact;

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const store = useRemoteStore.getState();
      // From a task or an artifact, back to its list first.
      if (inDetail) store.setTab(open.tab);
      else store.close();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open, inDetail]);

  const found = open && findWorkdesk(hosts, open.ref);
  if (!open || !found) return null;
  const { host, workdesk } = found;
  const store = useRemoteStore.getState();
  const thread = workdesk.threads.find((th) => th.terminalId === open.chat?.ref.entityId) ?? null;
  return (
    <PaneFrame label={`${workdesk.name} ${t.rh.on(host.name)}`} title={workdesk.name} glowKey={`remote:${remoteKey(open.ref)}`} wide>
      <div className="flex h-[var(--pane-header-height)] shrink-0 items-center gap-2 border-b border-[var(--divider)] bg-[var(--surface-pane)] pl-4 pr-2">
        <Monitor size={16} strokeWidth={1.75} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" />
        <span className="min-w-0 truncate text-[length:var(--text-md)] font-semibold text-[var(--text-primary)]">{workdesk.name}</span>
        <span className="tc-meta min-w-0 truncate">{t.rh.on(host.name)}</span>
        {host.channel === "dev" && <StatusChip>{t.rh.dev}</StatusChip>}
        <span className="flex-1" />
        <PaneAsideButton />
        <IconButton label={`${t.close} (Esc)`} onClick={store.close}>
          <X size={14} strokeWidth={1.75} />
        </IconButton>
      </div>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--divider)] px-4 py-2">
        {inDetail && (
          <Button size="sm" tone="quiet" onClick={() => store.setTab(open.tab)}>
            <ChevronLeft size={14} strokeWidth={1.75} aria-hidden="true" />
            {t.rh.back}
          </Button>
        )}
        <Segmented label={t.rh.view} value={open.tab} options={TABS.map((tab) => ({ value: tab, label: t.rh.tabs[tab] }))} onChange={store.setTab} />
        {open.tab === "chat" && thread && <span className="tc-meta min-w-0 truncate">{thread.name}</span>}
      </div>
      {host.state !== "online" ? (
        <Notice>{t.rh.away(host.name)}</Notice>
      ) : problem ? (
        <Notice tone="err">{t.rh.refusal(problem.refusal, host.name)}</Notice>
      ) : !canThere(host, "drive") ? (
        <Notice>{t.rh.lookOnly(host.name)}</Notice>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">
        {open.tab === "chat" ? (
          open.chat ? (
            <RemoteThread key={remoteKey(open.chat.ref)} host={host} thread={thread} chat={open.chat} />
          ) : (
            <EmptyState>{t.rh.noChat}</EmptyState>
          )
        ) : open.tab === "agents" ? (
          <RemoteAgents host={host} workdesk={workdesk} />
        ) : open.tab === "tasks" ? (
          <RemoteTasks host={host} workdesk={workdesk} open={open} />
        ) : (
          <RemoteArtifacts host={host} open={open} />
        )}
      </div>
    </PaneFrame>
  );
}

function Notice({ tone, children }: { tone?: "err"; children: React.ReactNode }) {
  return (
    <p role={tone ? "alert" : "status"} className={`shrink-0 border-b border-[var(--divider)] px-4 py-2 text-[length:var(--text-sm)] ${tone ? "bg-[var(--status-err-soft)] text-[var(--status-err-ink)]" : "bg-[var(--surface-inset)] text-[var(--text-secondary)]"}`}>
      {children}
    </p>
  );
}
