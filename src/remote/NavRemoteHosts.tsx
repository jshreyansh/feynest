import { Monitor } from "lucide-react";
import { useState } from "react";
import { remoteKey, type RemoteHost, type RemoteHostState } from "../../shared/host-protocol";
import { useT } from "../i18n/useT";
import { StatusChip } from "../components/ui/parts";
import { asksIn } from "./remoteModel";
import { useRemoteStore } from "./remoteStore";

const DOT: Record<RemoteHostState, string> = {
  online: "var(--status-ok)",
  connecting: "var(--text-muted)",
  asleep: "var(--text-muted)",
  offline: "var(--status-warn)",
};

/** Under this Mac's own workdesk: the workdesks on your other hosts, by host. Nothing until one is connected. */
export function NavRemoteHosts() {
  const t = useT();
  const hosts = useRemoteStore((s) => s.hosts);
  if (!hosts.length) return null;
  return (
    <section aria-label={t.rh.section} className="mt-3 flex flex-col gap-1">
      <div className="flex h-7 items-center px-2">
        <span className="tc-eyebrow">{t.rh.section}</span>
      </div>
      {hosts.map((host) => (
        <HostGroup key={host.hostId} host={host} />
      ))}
    </section>
  );
}

function HostGroup({ host }: { host: RemoteHost }) {
  const t = useT();
  const [open, setOpen] = useState(true);
  const openRef = useRemoteStore((s) => s.open?.ref ?? null);
  const openKey = openRef ? remoteKey(openRef) : null;
  const shared = host.grants.includes("view");
  const away = host.state !== "online";
  return (
    <div className="flex flex-col gap-px" data-remote-host={host.hostId}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={`${host.name}: ${t.rh.state[host.state]}`}
        className="tc-sq-ctl flex h-7 w-full items-center gap-2.5 px-2 text-left hover:bg-[var(--fill-hover)]"
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--text-muted)]">
          <Monitor size={14} strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span className="min-w-0 truncate text-[12.5px] font-medium text-[var(--text-primary)]">{host.name}</span>
        {host.channel === "dev" && <StatusChip>{t.rh.dev}</StatusChip>}
        <span className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
          <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ background: DOT[host.state] }} />
          {t.rh.state[host.state]}
        </span>
      </button>
      {open &&
        (host.workdesks.length === 0 ? (
          host.state === "online" && <span className="tc-meta py-1 pl-[34px] pr-2">{shared ? t.rh.noWorkdesks : t.rh.notShared}</span>
        ) : (
          host.workdesks.map((w) => {
            const ref = { hostId: host.hostId, workdeskId: w.workdeskId };
            const key = remoteKey(ref);
            const selected = key === openKey;
            const asks = asksIn(host, w).length;
            const busy = !away && w.threads.some((th) => th.busy);
            return (
              <button
                key={key}
                type="button"
                data-nav-pick=""
                aria-current={selected || undefined}
                title={`${w.name} ${t.rh.on(host.name)}`}
                onClick={() => useRemoteStore.getState().openWorkdesk(ref)}
                className={`tc-sq-ctl flex h-7 w-full items-center gap-2 pl-[34px] pr-2 text-left ${selected ? "bg-[var(--fill-selected)]" : "hover:bg-[var(--fill-hover)]"}`}
              >
                <span className={`min-w-0 flex-1 truncate text-[12.5px] ${selected ? "text-[var(--text-primary)]" : away ? "text-[var(--text-muted)]" : "text-[var(--text-secondary)]"}`}>{w.name}</span>
                {asks > 0 ? (
                  <span className="shrink-0 text-[11px] text-[var(--status-warn-ink)]">{t.rh.waiting(asks)}</span>
                ) : busy ? (
                  <span className="shrink-0 text-[11px] text-[var(--text-muted)]">{t.rh.working}</span>
                ) : null}
              </button>
            );
          })
        ))}
    </div>
  );
}
