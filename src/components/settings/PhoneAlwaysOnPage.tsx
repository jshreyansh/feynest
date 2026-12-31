import { Fragment, useEffect, useRef, useState } from "react";
import { Check, Laptop, Lock, Minus, Plug, Server, Smartphone } from "lucide-react";
import type { MobileStatus } from "../../../shared/mobile-protocol";
import { useT } from "../../i18n/useT";
import { useAlwaysOnHostStore } from "../../stores/alwaysOnHostStore";
import { AlwaysOnHostSettings } from "../AlwaysOnHostSettings";
import { PhoneSettings } from "../PhoneSettings";
import { Segmented, StatusChip } from "../ui/parts";
import { agentIcon } from "../../toolbar/agentIcons";
import { AgentMarks } from "./settingsKit";
import { SettingsPageHeader } from "./settingsShared";

/** Your phone, this Mac and the host: which are connected right now, and what outlives what. */
function ConnectionMap() {
  const t = useT();
  const api = window.feynest?.mobile;
  const [phone, setPhone] = useState<MobileStatus | null>(null);
  // The host section below keeps this fresh.
  const host = useAlwaysOnHostStore((s) => s.status);

  useEffect(() => {
    if (!api) return;
    let live = true;
    const off = api.onChange((next) => live && setPhone(next));
    void api.status().then((next) => live && setPhone(next)).catch(() => {});
    return () => {
      live = false;
      off?.();
    };
  }, [api]);

  const phones = (phone?.devices ?? []).filter((d) => d.kind === "phone");
  const online = phones.some((d) => d.online);
  const relay = phone?.enabled ? phone.relay : "off";
  const hostRuns = host?.state === "running";
  const remote = !!host && !host.isLocal;
  const rows = [
    { label: t.sv.worksPhone, works: [true, false, false] },
    { label: remote ? t.host.remoteHost : t.sv.worksHost, works: [true, true, remote] },
  ];

  return (
    <div className="st-card">
      <div className="st-topo bg-[var(--surface-inset)]">
        <div className="st-node">
          <span className="st-node-art"><Smartphone size={44} strokeWidth={1} /></span>
          <span className="st-card-title">{phones.length === 1 ? phones[0].name : t.sv.topoPhone}</span>
          <StatusChip tone={online ? "ok" : "neutral"}>
            {online ? t.sv.topoOnline : phones.length === 0 ? t.sv.topoPhoneNone : t.sv.topoPhones(phones.length)}
          </StatusChip>
        </div>
        <span className="st-link" data-live={online ? "" : undefined} title={t.sv.topoRelay}>
          <span className="st-link-badge"><Lock size={11} strokeWidth={1.75} aria-label={t.sv.topoRelay} /></span>
        </span>
        <div className="st-node">
          <span className="st-node-art"><Laptop size={58} strokeWidth={1} /></span>
          <span className="st-card-title max-w-full truncate" title={phone?.macName}>{phone?.macName || t.sv.topoMac}</span>
          <StatusChip tone={relay === "live" ? "ok" : relay === "error" ? "err" : relay === "connecting" ? "info" : "neutral"}>
            {t.sv.topoRelayStates[relay]}
          </StatusChip>
        </div>
        <span className="st-link" data-live={hostRuns ? "" : undefined}>
          <span className="st-link-badge"><Plug size={11} strokeWidth={1.75} aria-hidden="true" /></span>
        </span>
        <div className="st-node">
          <span className="st-node-art"><Server size={46} strokeWidth={1} /></span>
          <span className="st-card-title">{t.sv.topoHost}</span>
          <StatusChip tone={hostRuns ? "ok" : !host || host.state === "stopped" ? "neutral" : "warn"}>
            {!host ? t.sv.topoHostUnset
              : hostRuns && host.activeAgents ? t.sv.topoHostAgents(host.activeAgents)
              : t.host.states[host.state]}
          </StatusChip>
        </div>
      </div>
      <div className="border-t border-[var(--divider)]">
        <div className="st-matrix">
          <span>{t.sv.worksWhen}</span>
          <span>{t.sv.worksOpen}</span>
          <span>{t.sv.worksQuit}</span>
          <span>{t.sv.worksAsleep}</span>
          {rows.map((row) => (
            <Fragment key={row.label}>
              <span className="text-[var(--text-primary)]">{row.label}</span>
              {row.works.map((yes, i) => (
                <span key={i} className={`flex items-center gap-1.5 ${yes ? "text-[var(--text-primary)]" : "text-[var(--text-metadata)]"}`}>
                  {yes
                    ? <Check size={13} strokeWidth={2} className="text-[var(--status-ok-ink)]" aria-hidden="true" />
                    : <Minus size={13} strokeWidth={1.75} aria-hidden="true" />}
                  {yes ? t.sv.worksYes : t.sv.worksNo}
                </span>
              ))}
            </Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

export function PhoneAlwaysOnPage({
  initialSection = "phone",
  onClose,
}: {
  initialSection?: "phone" | "host";
  onClose: () => void;
}) {
  const t = useT();
  const [section, setSection] = useState<"phone" | "host">(initialSection);
  const phoneRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSection(initialSection);
    if (initialSection === "host") {
      requestAnimationFrame(() => {
        hostRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
  }, [initialSection]);

  const jumpTo = (next: "phone" | "host") => {
    setSection(next);
    const target = next === "host" ? hostRef.current : phoneRef.current;
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SettingsPageHeader
        title={t.settings_phone_always_on}
        onClose={onClose}
        actions={
          <Segmented
            as="tabs"
            label={t.settings_phone_always_on}
            value={section}
            options={[
              { value: "phone", label: t.settings_phone },
              { value: "host", label: t.settings_host },
            ]}
            onChange={jumpTo}
          />
        }
      />
      <div className="flex flex-1 flex-col gap-8 overflow-y-auto px-6 py-5">
        <ConnectionMap />

        <div ref={phoneRef} data-settings-section="phone-companion" className="st-embed flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {t.ph.title}
            </h2>
            <p className="tc-meta">{t.ph.subtitle}</p>
          </div>
          <PhoneSettings hideHeader />
        </div>

        <div
          ref={hostRef}
          data-settings-section="phone-always-on-host"
          className="st-embed flex flex-col gap-3 border-t border-[var(--divider)] pt-6"
        >
          <div className="flex flex-col gap-0.5">
            <h2 className="text-[14px] font-semibold text-[var(--text-primary)]">
              {t.host.title}
            </h2>
            <p className="tc-meta">{t.host.subtitle}</p>
          </div>
          <AgentMarks.Provider value={agentIcon}><AlwaysOnHostSettings hideHeader /></AgentMarks.Provider>
        </div>
      </div>
    </div>
  );
}
