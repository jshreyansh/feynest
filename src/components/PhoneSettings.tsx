import { useEffect, useState } from "react";
import type { HostGrant } from "../../shared/host-protocol";
import type { MobileStatus } from "../../shared/mobile-protocol";
import { Check, Laptop, QrCode, Server, ShieldCheck, Smartphone } from "lucide-react";
import { useT } from "../i18n/useT";
import { PairingCard } from "./settings/PairingCard";
import { Blank, Block, Item, List, Note } from "./settings/settingsKit";
import { Button, Dropdown, StatusChip, Switch, TextInput } from "./ui/parts";
import { ConfirmDialog } from "./ui/ConfirmDialog";

/** What another host may do here, as whole choices rather than four switches. */
type HostAccess = "look" | "answer" | "steer";
const ACCESS_GRANTS: Record<HostAccess, HostGrant[]> = { look: ["view"], answer: ["view", "answer"], steer: ["view", "answer", "drive"] };
const accessOf = (grants: readonly HostGrant[]): HostAccess => (grants.includes("drive") ? "steer" : grants.includes("answer") ? "answer" : "look");

/** Feynest on the phone: turn it on, pair a phone by scanning a QR code, remove one. */
export function PhoneSettings({ hideHeader = false }: { hideHeader?: boolean } = {}) {
  const t = useT();
  const words = t.ph;
  const api = window.feynest?.mobile;
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [removing, setRemoving] = useState<{ deviceId: string; name: string; host: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [macNameDraft, setMacNameDraft] = useState("");
  const [macNameSaved, setMacNameSaved] = useState(false);

  useEffect(() => {
    if (!api) return;
    void api.status().then((s) => {
      setStatus(s);
      if (s) setMacNameDraft(s.macName);
    });
    return api.onChange((s) => {
      setStatus(s);
      setMacNameDraft((prev) => (prev ? prev : s.macName));
    });
  }, [api]);

  // The code's minutes left, and its end.
  useEffect(() => {
    if (!status?.pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [status?.pairing]);

  if (!api || !status) return null;

  const minutesLeft = status.pairing ? Math.max(0, Math.ceil((Date.parse(status.pairing.expiresAt) - now) / 60_000)) : 0;
  const pairing = status.pairing && minutesLeft > 0 ? status.pairing : null;
  const relayTrouble = status.relay === "error" || status.relay === "not_configured";
  const phones = status.devices.filter((d) => d.kind !== "host");
  const hosts = status.devices.filter((d) => d.kind === "host");
  const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const trimmedName = macNameDraft.trim();
  const macNameDirty = trimmedName !== status.macName;

  const commitMacName = () => {
    if (!api.setMacName || !macNameDirty) return;
    void api.setMacName(trimmedName).then((next) => {
      if (!next) return;
      setStatus(next);
      setMacNameDraft(next.macName);
      setMacNameSaved(true);
      setTimeout(() => setMacNameSaved(false), 1800);
    });
  };

  const pairButton = (
    <Button size="sm" tone="primary" disabled={status.relay !== "live"} onClick={() => void api.startPairing().then((s) => s && setStatus(s))}>
      {words.pair}
    </Button>
  );
  const seen = (d: MobileStatus["devices"][number]) =>
    d.online ? <StatusChip tone="ok">{words.onlineNow}</StatusChip> : null;
  const facts = (d: MobileStatus["devices"][number], since: string) =>
    `${since}${!d.online && d.lastSeenAt ? ` · ${words.lastSeen(date(d.lastSeenAt))}` : ""}`;

  return (
    <div className="flex flex-col gap-6" data-settings-section="phone">
      {!hideHeader && (
        <div className="flex flex-col gap-1">
          <span className="tc-body-sm text-[var(--text-primary)]">{words.title}</span>
          <span className="tc-meta">{words.subtitle}</span>
        </div>
      )}

      <div className="flex flex-col gap-2.5">
        <List>
          <Item
            icon={Smartphone}
            title={words.enable}
            chips={status.enabled && !relayTrouble && <StatusChip tone={status.relay === "live" ? "ok" : "neutral"}>{words.relay[status.relay]}</StatusChip>}
            meta={words.enableDesc}
            actions={<Switch checked={status.enabled} onChange={(on) => void api.setEnabled(on).then((s) => s && setStatus(s))} label={words.enable} />}
          />
          {status.enabled && (
            <Item
              icon={Laptop}
              title={<label htmlFor="phone-mac-name">{words.macName}</label>}
              meta={words.macNameDesc}
              actions={
                <>
                  <TextInput
                    id="phone-mac-name"
                    value={macNameDraft}
                    onChange={(e) => {
                      setMacNameDraft(e.target.value);
                      if (macNameSaved) setMacNameSaved(false);
                    }}
                    onBlur={commitMacName}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.currentTarget.blur();
                        commitMacName();
                      }
                    }}
                    placeholder={words.macNamePlaceholder}
                    maxLength={64}
                    className="!w-[240px]"
                  />
                  {macNameDirty ? (
                    <Button size="sm" tone="primary" onClick={commitMacName}>
                      {words.macNameSave}
                    </Button>
                  ) : macNameSaved ? (
                    <span role="status" className="tc-meta flex items-center gap-1 !text-[var(--status-ok-ink)]">
                      <Check size={13} strokeWidth={2} aria-hidden="true" />
                      {words.macNameSaved}
                    </span>
                  ) : null}
                </>
              }
            />
          )}
        </List>
        {status.enabled && relayTrouble && (
          <Note tone={status.relay === "error" ? "err" : "warn"} role="status">{words.relay[status.relay]}</Note>
        )}
      </div>

      {status.enabled && (
        <>
          <Block title={words.devices} count={phones.length} action={!pairing && phones.length > 0 && pairButton}>
            {pairing && (
              <div className="st-card">
                <PairingCard
                  link={pairing.link}
                  code={pairing.code}
                  note={words.pairExpires(minutesLeft)}
                  footer={<Button size="sm" onClick={() => void api.cancelPairing().then((s) => s && setStatus(s))}>{words.cancel}</Button>}
                />
              </div>
            )}
            {phones.length > 0 ? (
              <List>
                {phones.map((d) => (
                  <Item
                    key={d.deviceId}
                    icon={Smartphone}
                    title={d.name}
                    chips={seen(d)}
                    meta={facts(d, words.pairedOn(date(d.pairedAt)))}
                    actions={
                      <Button size="sm" tone="quiet" aria-label={`${words.remove} ${d.name}`} onClick={() => setRemoving({ deviceId: d.deviceId, name: d.name, host: false })}>
                        {words.remove}
                      </Button>
                    }
                  />
                ))}
              </List>
            ) : (
              !pairing && <Blank icon={QrCode} title={words.noDevices} action={pairButton}>{words.pairDesc}</Blank>
            )}
          </Block>

          {hosts.length > 0 && (
            <Block title={words.hosts} count={hosts.length} hint={words.hostsDesc}>
              <List>
                {hosts.map((d) => (
                  <Item
                    key={d.deviceId}
                    icon={Server}
                    title={d.name}
                    chips={seen(d)}
                    meta={facts(d, words.connectedOn(date(d.pairedAt)))}
                    actions={
                      <>
                        <Dropdown
                          size="sm"
                          label={words.access(d.name)}
                          value={accessOf(d.grants)}
                          options={(["look", "answer", "steer"] as const).map((value) => ({ value, label: words.accessLevels[value] }))}
                          onChange={(level) => void api.setGrants?.(d.deviceId, ACCESS_GRANTS[level]).then((s) => s && setStatus(s))}
                        />
                        <Button size="sm" tone="quiet" aria-label={`${words.remove} ${d.name}`} onClick={() => setRemoving({ deviceId: d.deviceId, name: d.name, host: true })}>
                          {words.remove}
                        </Button>
                      </>
                    }
                  />
                ))}
              </List>
            </Block>
          )}

          <Note icon={ShieldCheck}>{words.rules}</Note>
        </>
      )}

      {removing && (
        <ConfirmDialog
          open
          title={words.remove}
          body={removing.host ? words.removeHostConfirm(removing.name) : words.removeConfirm(removing.name)}
          confirmLabel={words.remove}
          confirmTone="danger"
          onConfirm={() => {
            const id = removing.deviceId;
            setRemoving(null);
            void api.removeDevice(id).then((s) => s && setStatus(s));
          }}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
